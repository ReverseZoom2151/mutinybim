/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { absent, known, unknown } from "../src/evidence";
import { checkChord, checkClose, checkDesktopTarget, checkRefusedWindow, markRootWindows, type WindowFacts } from "../src/desktop/match";
import { BUILT_IN_RULES, builtInRulesAreValid, loadDesktopRules, REFUSED_CATEGORIES, type DesktopRules, type Platform } from "../src/desktop/rules";
import { REFUSAL_CODES } from "../src/refusal";

function rules(platform: Platform = "windows", extension?: unknown): DesktopRules {
  const made = loadDesktopRules(platform, extension);
  if (!made.ok) throw new Error(made.code);
  return made.rules;
}
const win = (image: string, windowClass = "Chrome_WidgetWin_1", owners: WindowFacts["owners"] = absent()): WindowFacts =>
  ({ image: known(image), windowClass: known(windowClass), owners });
const unlocked = known("unlocked" as const);
const code = (result: { ok: boolean; code?: string }) => (result.ok ? "ok" : result.code);
const category = (result: { ok: boolean; category?: string }) => (result.ok ? "ok" : result.category);
const ALLOWED = ["C:\\Program Files\\Autodesk\\Revit 2026\\Revit.exe"];

describe("desktop refused set: data", () => {
  it("is valid against its own schema, and has entries in every category on every platform", () => {
    expect(builtInRulesAreValid()).toBe(true);
    for (const platform of ["windows", "macos", "linux"] as const) {
      for (const cat of REFUSED_CATEGORIES) {
        expect(BUILT_IN_RULES.refusedTargets.some((entry) => entry.platform === platform && entry.category === cat)).toBe(true);
      }
      expect(BUILT_IN_RULES.protectedProcesses.some((entry) => entry.platform === platform)).toBe(true);
    }
  });

  it("registers the refusal codes the trace records", () => {
    for (const name of ["refused_target", "screen_locked", "shortcut_refused", "protected_process", "app_not_allowed"]) expect(REFUSAL_CODES).toContain(name);
  });

  it("lets configuration add entries but never remove one", () => {
    const extended = rules("windows", { refusedTargets: [{ platform: "windows", category: "credential_store", image: "vault-tool.exe", why: "a team vault" }] });
    expect(extended.refusedTargets.length).toBe(rules().refusedTargets.length + 1);
    expect(category(checkRefusedWindow(extended, win("D:\\tools\\Vault-Tool.exe")))).toBe("credential_store");
    expect(extended.digest).not.toBe(rules().digest);
    for (const bad of [
      { remove: ["cmd.exe"] },
      { allow: ["cmd.exe"] },
      { refusedTargets: [{ platform: "windows", category: "terminal", why: "no image or class" }] },
      { refusedTargets: [{ platform: "windows", category: "terminal", image: "C:\\Windows\\cmd.exe", why: "a path, not a name" }] },
      { refusedTargets: [{ platform: "windows", category: "games", image: "x.exe", why: "unknown category" }] },
      { blockedChords: [{ platform: "windows", keys: [], why: "empty" }] },
      { protectedProcesses: "svchost.exe" },
    ]) expect(code(loadDesktopRules("windows", bad))).toBe("bad_policy");
    expect(code(loadDesktopRules("beos"))).toBe("bad_policy");
  });

  it("is frozen and carries a sha384 digest", () => {
    const made = rules();
    expect(made.digest).toMatch(/^[0-9a-f]{96}$/);
    expect(Object.isFrozen(made) && Object.isFrozen(made.refusedTargets) && Object.isFrozen(made.refusedTargets[0])).toBe(true);
    expect(rules().digest).toBe(made.digest);
    expect(rules("linux").digest).not.toBe(made.digest);
  });
});

describe("desktop refused set: windows", () => {
  it("refuses each category on Windows, by resolved image or class", () => {
    expect(category(checkRefusedWindow(rules(), win("C:\\Windows\\System32\\cmd.exe", "ConsoleWindowClass")))).toBe("terminal");
    expect(category(checkRefusedWindow(rules(), win("C:\\Program Files\\WindowsApps\\WindowsTerminal.exe")))).toBe("terminal");
    expect(category(checkRefusedWindow(rules(), win("C:\\Windows\\explorer.exe", "#32770")))).toBe("launcher");
    expect(category(checkRefusedWindow(rules(), win("C:\\Windows\\System32\\wscript.exe")))).toBe("launcher");
    expect(category(checkRefusedWindow(rules(), win("C:\\Program Files\\KeePassXC\\KeePassXC.exe")))).toBe("credential_store");
    expect(category(checkRefusedWindow(rules(), win("C:\\Windows\\System32\\consent.exe")))).toBe("os_security");
    expect(category(checkRefusedWindow(rules(), win("C:\\Windows\\System32\\someprompt.exe", "Credential Dialog Xaml Host")))).toBe("os_security");
  });

  it("refuses each category on macOS and Linux too", () => {
    expect(category(checkRefusedWindow(rules("macos"), win("/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal", "")))).toBe("terminal");
    expect(category(checkRefusedWindow(rules("macos"), win("/System/Library/CoreServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent", "")))).toBe("os_security");
    expect(category(checkRefusedWindow(rules("linux"), win("/usr/bin/keepassxc", "KeePassXC")))).toBe("credential_store");
    expect(category(checkRefusedWindow(rules("linux"), win("/usr/bin/krunner", "krunner")))).toBe("launcher");
    // Case is folded everywhere, so a capitalised copy is still refused.
    expect(category(checkRefusedWindow(rules("linux"), win("/opt/app/KeePassXC", "viewer")))).toBe("credential_store");
  });

  it("refuses a console owned by an allowed app", () => {
    const hosted = win("C:\\Program Files\\Autodesk\\Revit 2026\\Revit.exe", "ConsoleWindowClass");
    expect(category(checkDesktopTarget(rules(), { screen: unlocked, window: hosted, allowedApps: ALLOWED }))).toBe("terminal");
    const child = win("C:\\Program Files\\Autodesk\\Revit 2026\\Revit.exe", "#32770", known([{ image: known("C:\\Windows\\System32\\conhost.exe"), windowClass: known("ConsoleWindowClass") }]));
    const decision = checkDesktopTarget(rules(), { screen: unlocked, window: child, allowedApps: ALLOWED });
    expect([code(decision), category(decision)]).toEqual(["refused_target", "terminal"]);
  });

  it("ignores the title: a terminal titled after an allowed app is refused", () => {
    const disguised = { ...win("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "ConsoleWindowClass"), title: "Revit 2026 - Project1" };
    expect(category(checkDesktopTarget(rules(), { screen: unlocked, window: disguised, allowedApps: [...ALLOWED, "Revit 2026 - Project1"] }))).toBe("terminal");
  });

  it("lets the refused set win over an allowed entry for the same app", () => {
    const decision = checkDesktopTarget(rules(), { screen: unlocked, window: win("C:\\Program Files\\Bitwarden\\Bitwarden.exe"), allowedApps: ["Bitwarden.exe"] });
    expect([code(decision), category(decision)]).toEqual(["refused_target", "credential_store"]);
  });

  it("refuses a window it cannot resolve, before any look", () => {
    const cases: WindowFacts[] = [
      { image: unknown("access denied"), windowClass: known("X"), owners: absent() },
      { image: absent(), windowClass: known("X"), owners: absent() },
      { image: known("Revit.exe"), windowClass: unknown("read failed"), owners: absent() },
      { image: known("Revit.exe"), windowClass: known("X"), owners: unknown("read failed") },
      { image: known("Revit.exe"), windowClass: known("X"), owners: known([{ image: unknown("gone"), windowClass: known("Y") }]) },
    ];
    for (const window of cases) expect(category(checkDesktopTarget(rules(), { screen: unlocked, window, allowedApps: ALLOWED }))).toBe("unresolved");
  });

  it("allows an allowed app, and refuses one not on the list", () => {
    expect(checkDesktopTarget(rules(), { screen: unlocked, window: win("C:\\Program Files\\Autodesk\\Revit 2026\\REVIT.EXE", "Afx:Revit"), allowedApps: ALLOWED })).toEqual({ ok: true, image: "revit.exe" });
    expect(code(checkDesktopTarget(rules(), { screen: unlocked, window: win("C:\\Apps\\notepad.exe"), allowedApps: ALLOWED }))).toBe("app_not_allowed");
  });

  it("refuses everything while the screen is locked, on the secure desktop, or when the lock state is unknown", () => {
    const allowed = win("C:\\Program Files\\Autodesk\\Revit 2026\\Revit.exe");
    expect(code(checkDesktopTarget(rules(), { screen: known("locked"), window: allowed, allowedApps: ALLOWED }))).toBe("screen_locked");
    expect(code(checkDesktopTarget(rules(), { screen: known("secure_desktop"), window: allowed, allowedApps: ALLOWED }))).toBe("screen_locked");
    expect(code(checkDesktopTarget(rules(), { screen: unknown("no session"), window: allowed, allowedApps: ALLOWED }))).toBe("evidence_unknown");
  });

  it("marks refused windows in the root list", () => {
    const marked = markRootWindows(rules(), unlocked, [win("C:\\Program Files\\Autodesk\\Revit 2026\\Revit.exe"), win("C:\\Windows\\System32\\cmd.exe")], ALLOWED);
    expect(marked.map((entry) => [code(entry.decision), category(entry.decision)])).toEqual([["ok", "ok"], ["refused_target", "terminal"]]);
  });
});

describe("desktop refused set: chords", () => {
  it("refuses the Windows system chords and any chord that contains one", () => {
    for (const keys of [["alt", "f4"], ["win", "l"], ["win", "d"], ["win", "r"], ["win", "x"], ["win", "e"], ["alt", "tab"], ["ctrl", "shift", "esc"], ["ctrl", "win", "r"], ["shift", "alt", "F4"], ["Meta"]]) {
      expect([keys, code(checkChord(rules(), keys))]).toEqual([keys, "shortcut_refused"]);
    }
  });

  it("can never send Ctrl+Alt+Delete, on any platform or with any extension", () => {
    for (const platform of ["windows", "macos", "linux"] as const) {
      expect(code(checkChord(rules(platform), ["ctrl", "alt", "delete"]))).toBe("shortcut_refused");
      expect(code(checkChord(rules(platform), ["Control", "Shift", "Alt", "Del"]))).toBe("shortcut_refused");
    }
  });

  it("refuses system chords on macOS and Linux", () => {
    expect(code(checkChord(rules("macos"), ["cmd", "q"]))).toBe("shortcut_refused");
    expect(code(checkChord(rules("macos"), ["cmd", "option", "esc"]))).toBe("shortcut_refused");
    expect(code(checkChord(rules("linux"), ["ctrl", "alt", "t"]))).toBe("shortcut_refused");
    expect(code(checkChord(rules("linux"), ["super", "a"]))).toBe("shortcut_refused");
  });

  it("passes ordinary chords", () => {
    for (const keys of [["ctrl", "s"], ["ctrl", "c"], ["ctrl", "shift", "e"], ["alt", "f"], ["shift", "tab"], ["enter"], ["f4"], ["ctrl", "f4"]]) {
      expect([keys, code(checkChord(rules(), keys))]).toEqual([keys, "ok"]);
    }
    expect(code(checkChord(rules("macos"), ["cmd", "c"]))).toBe("ok");
  });

  it("refuses anything that is not a chord", () => {
    for (const keys of [[], ["a", "b"], "alt+f4", null, [3], ["ctrl", "a", "b", "c", "d", "e"]]) expect(code(checkChord(rules(), keys))).toBe("shortcut_refused");
  });
});

describe("desktop refused set: protected processes", () => {
  it("refuses closing a session-critical process, by exact image name", () => {
    expect(code(checkClose(rules(), known("C:\\Windows\\System32\\svchost.exe")))).toBe("protected_process");
    expect(code(checkClose(rules(), known("C:\\Windows\\explorer.exe")))).toBe("protected_process");
    expect(code(checkClose(rules("macos"), known("/System/Library/CoreServices/Dock.app/Contents/MacOS/Dock")))).toBe("protected_process");
  });

  it("never matches by substring", () => {
    expect(checkClose(rules(), known("C:\\Apps\\notsvchost.exe")).ok).toBe(true);
    expect(checkClose(rules(), known("C:\\Apps\\svchost.exe.bak")).ok).toBe(true);
    expect(checkClose(rules("linux"), known("/usr/bin/systemd-helper")).ok).toBe(true);
  });

  it("refuses a close it cannot resolve", () => {
    expect(code(checkClose(rules(), unknown("gone")))).toBe("evidence_unknown");
  });
});
