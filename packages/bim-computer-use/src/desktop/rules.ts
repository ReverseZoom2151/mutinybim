// SPDX-License-Identifier: Apache-2.0
//
// Desktop mode's fixed refused set (#3509): windows the agent may never look at or act on, system key chords it may
// never send, and session-critical processes it may never close. It is data, checked with a schema where it comes
// in. Configuration can add entries and can never remove one: the extension schema has no field that removes,
// and an unknown field is refused. The built-in set always applies, whatever the allowed-apps list says.
//
// Pure rules only. No driver reads a window yet; the matchers in ./match.ts take facts a driver will supply.

import { createHash } from "node:crypto";
import { z } from "zod";
import { refuse, type Refusal } from "../refusal";

export const PLATFORMS = ["windows", "macos", "linux"] as const;
export type Platform = (typeof PLATFORMS)[number];

/**
 * - `terminal`: terminals and consoles, including console windows hosted by another app;
 * - `launcher`: the Run box and other launch boxes, the desktop shell that hosts them, and script hosts;
 * - `credential_store`: password managers and credential stores;
 * - `os_security`: OS security, credential, sign-in, elevation and lock screens.
 */
export const REFUSED_CATEGORIES = ["terminal", "launcher", "credential_store", "os_security"] as const;
export type RefusedCategory = (typeof REFUSED_CATEGORIES)[number];

export interface RefusedTarget {
  readonly platform: Platform;
  readonly category: RefusedCategory;
  /** The resolved process image's file name, never a path, title or caller-supplied name. */
  readonly image?: string;
  /** The OS window class (Windows) or WM_CLASS (Linux). */
  readonly windowClass?: string;
  readonly why: string;
}

export interface BlockedChord {
  readonly platform: Platform;
  /** Modifiers and at most one key. A chord that holds all of these is refused too. */
  readonly keys: readonly string[];
  readonly why: string;
}

export interface ProtectedProcess {
  readonly platform: Platform;
  /** Matched by exact image name, never by substring. */
  readonly image: string;
  readonly why: string;
}

export interface DesktopRulesData {
  readonly refusedTargets: readonly RefusedTarget[];
  readonly blockedChords: readonly BlockedChord[];
  readonly protectedProcesses: readonly ProtectedProcess[];
}

// Strict on purpose, unlike most outside data: this is a safety list, so a field this code does not know (such as
// a "remove" or "allow") must fail the load rather than be dropped.
const platform = z.enum(PLATFORMS);
const why = z.string().min(1).max(200);
const imageName = z.string().min(1).max(128).regex(/^[^\\/\0]+$/, "an image file name, not a path");
const refusedTarget: z.ZodType<RefusedTarget> = z
  .strictObject({ platform, category: z.enum(REFUSED_CATEGORIES), image: imageName.optional(), windowClass: z.string().min(1).max(256).optional(), why })
  .refine((entry) => entry.image !== undefined || entry.windowClass !== undefined, "an entry needs an image or a window class");
const blockedChord: z.ZodType<BlockedChord> = z.strictObject({ platform, keys: z.array(z.string().min(1).max(32)).min(1).max(5), why });
const protectedProcess: z.ZodType<ProtectedProcess> = z.strictObject({ platform, image: imageName, why });
const extensionSchema = z.strictObject({
  refusedTargets: z.array(refusedTarget).max(500).optional(),
  blockedChords: z.array(blockedChord).max(200).optional(),
  protectedProcesses: z.array(protectedProcess).max(200).optional(),
});

const targets = (p: Platform, category: RefusedCategory, why: string, images: readonly string[], classes: readonly string[] = []): RefusedTarget[] => [
  ...images.map((image) => ({ platform: p, category, image, why })),
  ...classes.map((windowClass) => ({ platform: p, category, windowClass, why })),
];
const chords = (p: Platform, why: string, list: readonly (readonly string[])[]): BlockedChord[] => list.map((keys) => ({ platform: p, keys, why }));
const processes = (p: Platform, why: string, images: readonly string[]): ProtectedProcess[] => images.map((image) => ({ platform: p, image, why }));

const SHELL = "a shell: typing into it runs commands";
const LAUNCH = "launches programs or runs scripts";
const CREDS = "holds credentials the platform never touches";
const SECURITY = "decides what runs or who signs in";
const SYSTEM_CHORD = "acts on the whole machine, not the app";
const CRITICAL = "session-critical: closing it breaks the person's desktop";

/** The built-in set. Always applied; an extension only adds to it. */
export const BUILT_IN_RULES: DesktopRulesData = {
  refusedTargets: [
    ...targets("windows", "terminal", SHELL,
      ["cmd.exe", "powershell.exe", "pwsh.exe", "powershell_ise.exe", "conhost.exe", "openconsole.exe", "windowsterminal.exe", "wt.exe", "bash.exe", "wsl.exe", "wslhost.exe", "mintty.exe", "putty.exe", "conemu.exe", "conemu64.exe", "alacritty.exe", "wezterm-gui.exe"],
      ["ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow", "mintty", "VirtualConsoleClass", "PuTTY"]),
    ...targets("windows", "launcher", LAUNCH, ["explorer.exe", "wscript.exe", "cscript.exe", "mshta.exe", "searchhost.exe", "searchapp.exe", "startmenuexperiencehost.exe", "powertoys.powerlauncher.exe"]),
    ...targets("windows", "credential_store", CREDS, ["1password.exe", "bitwarden.exe", "keepass.exe", "keepassxc.exe", "dashlane.exe", "nordpass.exe", "enpass.exe", "roboform.exe", "keeperpasswordmanager.exe"]),
    ...targets("windows", "os_security", SECURITY,
      ["consent.exe", "credentialuibroker.exe", "logonui.exe", "lockapp.exe", "winlogon.exe", "sechealthui.exe", "useraccountcontrolsettings.exe"],
      ["Credential Dialog Xaml Host"]),
    ...targets("macos", "terminal", SHELL, ["Terminal", "iTerm2", "Alacritty", "kitty", "wezterm-gui", "Ghostty"]),
    ...targets("macos", "launcher", LAUNCH, ["Script Editor", "osascript", "Spotlight", "Raycast", "Alfred"]),
    ...targets("macos", "credential_store", CREDS, ["1Password", "Bitwarden", "KeePassXC", "Keychain Access", "Passwords"]),
    ...targets("macos", "os_security", SECURITY, ["SecurityAgent", "loginwindow", "coreautha", "ScreenSaverEngine"]),
    ...targets("linux", "terminal", SHELL,
      ["gnome-terminal-server", "konsole", "xterm", "alacritty", "kitty", "xfce4-terminal", "tilix", "terminator", "wezterm-gui", "foot", "ptyxis"],
      ["Gnome-terminal", "konsole", "XTerm", "Alacritty", "kitty"]),
    ...targets("linux", "launcher", LAUNCH, ["krunner", "rofi", "dmenu", "albert", "ulauncher"]),
    ...targets("linux", "credential_store", CREDS, ["keepassxc", "bitwarden", "1password", "seahorse"]),
    ...targets("linux", "os_security", SECURITY, ["polkit-gnome-authentication-agent-1", "polkit-kde-authentication-agent-1", "lxpolkit", "gcr-prompter", "xscreensaver", "i3lock", "swaylock"]),
  ],
  blockedChords: [
    // On Windows and Linux the Windows or Super key belongs to the system, so any chord holding it is refused.
    ...chords("windows", SYSTEM_CHORD, [["meta"], ["alt", "f4"], ["alt", "tab"], ["alt", "escape"], ["ctrl", "escape"], ["ctrl", "shift", "escape"], ["ctrl", "alt", "tab"]]),
    ...chords("macos", SYSTEM_CHORD, [["meta", "q"], ["meta", "w"], ["meta", "tab"], ["meta", "space"], ["ctrl", "meta", "q"], ["meta", "alt", "escape"], ["meta", "shift", "q"], ["ctrl", "space"], ["ctrl", "up"], ["ctrl", "down"], ["meta", "alt", "d"]]),
    ...chords("linux", SYSTEM_CHORD, [["meta"], ["alt", "f4"], ["alt", "f2"], ["alt", "tab"], ["ctrl", "alt", "backspace"], ["ctrl", "alt", "l"], ["ctrl", "alt", "t"], ["ctrl", "alt", "f1"], ["ctrl", "alt", "f2"], ["ctrl", "alt", "f3"], ["ctrl", "alt", "f4"], ["ctrl", "alt", "f5"], ["ctrl", "alt", "f6"], ["ctrl", "alt", "f7"]]),
  ],
  protectedProcesses: [
    ...processes("windows", CRITICAL, ["system", "registry", "smss.exe", "csrss.exe", "wininit.exe", "winlogon.exe", "services.exe", "lsass.exe", "svchost.exe", "dwm.exe", "explorer.exe", "sihost.exe", "fontdrvhost.exe", "ctfmon.exe", "taskhostw.exe"]),
    ...processes("macos", CRITICAL, ["kernel_task", "launchd", "WindowServer", "loginwindow", "Dock", "Finder", "SystemUIServer", "ControlCenter"]),
    ...processes("linux", CRITICAL, ["systemd", "init", "Xorg", "Xwayland", "gnome-shell", "kwin_wayland", "kwin_x11", "plasmashell", "dbus-daemon", "dbus-broker", "gdm", "sddm", "lightdm"]),
  ],
};

/** Ctrl+Alt+Delete cannot be sent on any platform, by any rule or extension. */
export const NEVER_SENDABLE: readonly (readonly string[])[] = [["ctrl", "alt", "delete"]];

/** The rules for one platform, frozen, with a sha384 digest for the trace. */
export interface DesktopRules extends DesktopRulesData {
  readonly platform: Platform;
  readonly digest: string;
}

const freezeAll = <T extends object>(items: readonly T[]): readonly T[] => Object.freeze(items.map((item) => Object.freeze({ ...item })));

/**
 * Builds the rules for one platform: the built-in set plus any extension. The extension is outside data and is
 * checked here; a bad one is refused whole, never half-applied and never treated as empty.
 */
export function loadDesktopRules(platformInput: unknown, extension?: unknown): { ok: true; rules: DesktopRules } | Refusal {
  const which = platform.safeParse(platformInput);
  if (!which.success) return refuse("bad_policy", "the platform is not windows, macos or linux");
  const extra = extensionSchema.safeParse(extension ?? {});
  if (!extra.success) return refuse("bad_policy", "the refused-set extension has unknown, missing or malformed fields");
  const on = <T extends { platform: Platform }>(items: readonly T[]) => items.filter((item) => item.platform === which.data);
  const body: DesktopRulesData = {
    refusedTargets: on([...BUILT_IN_RULES.refusedTargets, ...(extra.data.refusedTargets ?? [])]),
    blockedChords: on([...BUILT_IN_RULES.blockedChords, ...(extra.data.blockedChords ?? [])]),
    protectedProcesses: on([...BUILT_IN_RULES.protectedProcesses, ...(extra.data.protectedProcesses ?? [])]),
  };
  const digest = createHash("sha384").update(JSON.stringify({ platform: which.data, ...body })).digest("hex");
  return {
    ok: true,
    rules: Object.freeze({
      platform: which.data,
      refusedTargets: freezeAll(body.refusedTargets),
      blockedChords: freezeAll(body.blockedChords),
      protectedProcesses: freezeAll(body.protectedProcesses),
      digest,
    }),
  };
}

/** Checks the built-in data against its own schema; a test calls this so a bad edit fails CI, not a session. */
export const builtInRulesAreValid = (): boolean => extensionSchema.safeParse(BUILT_IN_RULES).success;
