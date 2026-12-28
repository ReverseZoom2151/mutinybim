// SPDX-License-Identifier: Apache-2.0
//
// Traces and screenshots go only to a folder that the person owns and nobody else can read (#3503). On Windows that
// means the person, SYSTEM and Administrators; elsewhere, mode 700 and owned by this user. A folder that cannot be
// shown to be private is refused before anything is written (#3498: unknown is not "private").

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { absent, known, unknown, type Evidence } from "./evidence";

const SYSTEM_SIDS = new Set(["SY", "S-1-5-18", "BA", "S-1-5-32-544"]);

/** The trustees of every "allow" entry in an SDDL string, for example `D:PAI(A;OICI;FA;;;SY)`. */
export function allowedTrusteesFromSddl(sddl: string): Evidence<string[]> {
  const dacl = sddl.slice(sddl.indexOf("D:"));
  if (!sddl.includes("D:")) return unknown("the folder's access list could not be read");
  const aces = [...dacl.matchAll(/\(([^;()]*);([^;()]*);([^;()]*);([^;()]*);([^;()]*);([^;()]*)\)/g)];
  if (aces.length === 0) return unknown("the folder's access list has no entries");
  return known(aces.filter((ace) => ace[1] === "A" || ace[1] === "OA" || ace[1] === "XA").map((ace) => ace[6] ?? ""));
}

/** Private only when every allowed trustee is the person, SYSTEM or Administrators. */
export function sddlIsPrivate(sddl: string, userSid: string): Evidence<boolean> {
  const trustees = allowedTrusteesFromSddl(sddl);
  if (trustees.state !== "known") return trustees.state === "absent" ? absent() : unknown(trustees.reason);
  return known(trustees.value.every((sid) => sid === userSid || SYSTEM_SIDS.has(sid)));
}

const system32 = (exe: string) => path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", exe);

let cachedSid: string | null = null;

function windowsUserSid(): Evidence<string> {
  if (cachedSid) return known(cachedSid);
  try {
    const out = execFileSync(system32("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true, timeout: 10_000 });
    const sid = /"(S-1-5-[0-9-]+)"\s*$/.exec(out.trim())?.[1];
    if (!sid) return unknown("whoami gave no user id");
    cachedSid = sid;
    return known(sid);
  } catch {
    return unknown("whoami could not be run");
  }
}

function lockAndCheckWindows(dir: string): Evidence<boolean> {
  const sid = windowsUserSid();
  if (sid.state !== "known") return unknown(sid.state === "unknown" ? sid.reason : "no user id");
  const icacls = system32("icacls.exe");
  const saved = path.join(dir, ".acl-check");
  try {
    execFileSync(icacls, [dir, "/inheritance:r", "/grant:r", `*${sid.value}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F"], { windowsHide: true, timeout: 15_000, stdio: "ignore" });
    execFileSync(icacls, [dir, "/save", saved], { windowsHide: true, timeout: 15_000, stdio: "ignore" });
    const text = readFileSync(saved).toString("utf16le");
    return sddlIsPrivate(text, sid.value);
  } catch {
    return unknown("the folder's access list could not be set or read");
  } finally {
    rmSync(saved, { force: true });
  }
}

function checkPosix(dir: string): Evidence<boolean> {
  try {
    const stat = statSync(dir);
    const uid = typeof process.getuid === "function" ? process.getuid() : -1;
    if (uid < 0) return unknown("this platform reports no user id");
    return known(stat.uid === uid && (stat.mode & 0o077) === 0);
  } catch {
    return unknown("the folder could not be read");
  }
}

/** Shows whether `dir` is private. On Windows it first locks the folder to the person, SYSTEM and Administrators. */
export function makePrivate(dir: string): Evidence<boolean> {
  return process.platform === "win32" ? lockAndCheckWindows(dir) : checkPosix(dir);
}

/**
 * A fresh folder under the system temp folder (or `parent`), locked down, with the evidence that it is private.
 * Callers refuse to write unless `saidYes(result.private)`.
 */
export function createPrivateFolder(prefix: string, parent: string = tmpdir()): { dir: string; private: Evidence<boolean> } {
  const dir = mkdtempSync(path.join(parent, prefix));
  const isPrivate = makePrivate(dir);
  return { dir, private: isPrivate };
}
