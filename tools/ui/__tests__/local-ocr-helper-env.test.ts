/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// The OCR helper's environment (#3510): only the allow-list, the telemetry-off variables and MUTINY_OCR_*
// reach the child, and nothing starts when that environment cannot be built. A fake execFile stands in for
// the process, so nothing runs.
import {
  OcrHelperRefusedError,
  buildOcrHelperEnv,
  createLocalProcessRunner,
  createWindowsMediaOcrAdapter,
  type LocalExecFile,
} from "../local-ocr-adapter";

const SECRET = "sk-test-0123456789abcdef";
const parentEnv: NodeJS.ProcessEnv = {
  SystemRoot: "C:\\Windows",
  Path: "C:\\Windows\\system32",
  TEMP: "C:\\Temp",
  USERPROFILE: "C:\\Users\\person",
  ANTHROPIC_API_KEY: SECRET,
  OPENAI_API_KEY: SECRET,
  GITHUB_TOKEN: SECRET,
  MUTINY_SIGNING_KEY: SECRET,
  MUTINY_OCR_LANG: "xx-INJECTED",
};

const languageAvailable = JSON.stringify({ ok: true, status: "language_available", languageTag: "en-US", availableLanguages: ["en-US"] });
const recognized = JSON.stringify({
  ok: true,
  status: "ok",
  languageTag: "en-US",
  availableLanguages: ["en-US"],
  lines: [{ text: "Save", box: { x: 10, y: 10, width: 40, height: 12 }, words: [{ text: "Save", box: { x: 10, y: 10, width: 40, height: 12 } }] }],
});

interface FakeCall {
  readonly file: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

function fakeExecFile(stdout: string): { readonly execFile: LocalExecFile; readonly calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const execFile: LocalExecFile = (file, args, options, callback) => {
    calls.push({ file, args: [...args], env: { ...options.env } });
    callback(null, stdout, "");
    return undefined;
  };
  return { execFile, calls };
}

describe("OCR helper environment (#3510)", () => {
  it("never passes a key from the parent, and passes the allow-list, DO_NOT_TRACK and MUTINY_OCR_*", async () => {
    const fake = fakeExecFile(languageAvailable);
    const adapter = createWindowsMediaOcrAdapter({
      runner: createLocalProcessRunner({ execFile: fake.execFile, env: parentEnv, platform: "win32" }),
    });

    const result = await adapter.checkLanguageAvailability("en-US");

    expect(result.available).toBe(true);
    expect(fake.calls).toHaveLength(1);
    const env = fake.calls[0]!.env;
    expect(Object.values(env)).not.toContain(SECRET);
    for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "MUTINY_SIGNING_KEY", "USERPROFILE"]) {
      expect(env).not.toHaveProperty(name);
    }
    expect(env).toEqual({
      SystemRoot: "C:\\Windows",
      PATH: "C:\\Windows\\system32",
      TEMP: "C:\\Temp",
      DO_NOT_TRACK: "1",
      MUTINY_OCR_MODE: "check_language",
      MUTINY_OCR_LANG: "en-US",
    });
  });

  it("passes every MUTINY_OCR_* variable a crop needs, and the parent's own MUTINY_OCR_* never wins", async () => {
    const fake = fakeExecFile(recognized);
    const adapter = createWindowsMediaOcrAdapter({
      runner: createLocalProcessRunner({ execFile: fake.execFile, env: parentEnv, platform: "win32" }),
    });

    const result = await adapter.recognizeCrop({ imagePath: "C:\\tmp\\screen.png", crop: { x: 0, y: 0, width: 100, height: 50 }, languageTag: "en-US" });

    expect(result.ok).toBe(true);
    const env = fake.calls[0]!.env;
    expect(Object.keys(env).filter((name) => name.startsWith("MUTINY_OCR_")).sort()).toEqual([
      "MUTINY_OCR_CROP_H",
      "MUTINY_OCR_CROP_W",
      "MUTINY_OCR_CROP_X",
      "MUTINY_OCR_CROP_Y",
      "MUTINY_OCR_IMAGE_PATH",
      "MUTINY_OCR_LANG",
      "MUTINY_OCR_MODE",
      "MUTINY_OCR_SCREEN_OFFSET_X",
      "MUTINY_OCR_SCREEN_OFFSET_Y",
    ]);
    expect(env.MUTINY_OCR_LANG).toBe("en-US");
    expect(env.MUTINY_OCR_IMAGE_PATH).toBe("C:\\tmp\\screen.png");
    expect(env.DO_NOT_TRACK).toBe("1");
    expect(Object.values(env)).not.toContain(SECRET);
  });

  it("starts nothing and names the reason when the environment cannot be built", async () => {
    const fake = fakeExecFile(recognized);
    const { SystemRoot: _dropped, ...withoutSystemRoot } = parentEnv;
    const runner = createLocalProcessRunner({ execFile: fake.execFile, env: withoutSystemRoot, platform: "win32" });

    await expect(runner({ executable: "powershell.exe", args: [], env: { MUTINY_OCR_MODE: "check_language" }, timeoutMs: 1000 })).rejects.toMatchObject({
      name: "OcrHelperRefusedError",
      reason: "helper_env_refused",
      ruleId: "helper.env.required",
    });

    const adapter = createWindowsMediaOcrAdapter({ runner });
    const result = await adapter.recognizeCrop({ imagePath: "C:\\tmp\\screen.png", crop: { x: 0, y: 0, width: 100, height: 50 }, languageTag: "en-US" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.message).toContain("helper_env_refused");
    expect(result.message).not.toContain(SECRET);
    expect(fake.calls).toHaveLength(0);
  });

  it("starts nothing when reading the parent environment throws", async () => {
    const fake = fakeExecFile(recognized);
    const unreadable = new Proxy({} as NodeJS.ProcessEnv, {
      ownKeys: () => {
        throw new Error("environment unavailable");
      },
    });
    const runner = createLocalProcessRunner({ execFile: fake.execFile, env: unreadable, platform: "win32" });

    const refusal = await runner({ executable: "powershell.exe", args: [], env: {}, timeoutMs: 1000 }).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(OcrHelperRefusedError);
    expect((refusal as OcrHelperRefusedError).ruleId).toBe("helper.env.unreadable");
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses unknown variables even with the OCR prefix, or a value holding a NUL, before anything starts", async () => {
    const fake = fakeExecFile(recognized);
    const runner = createLocalProcessRunner({ execFile: fake.execFile, env: parentEnv, platform: "win32" });

    await expect(runner({ executable: "powershell.exe", args: [], env: { OPENAI_API_KEY: SECRET }, timeoutMs: 1000 })).rejects.toMatchObject({ ruleId: "ocr.env.name" });
    await expect(runner({ executable: "powershell.exe", args: [], env: { MUTINY_OCR_TOKEN: SECRET }, timeoutMs: 1000 })).rejects.toMatchObject({ ruleId: "ocr.env.name" });
    await expect(runner({ executable: "powershell.exe", args: [], env: { PATH: "C:\\elsewhere" }, timeoutMs: 1000 })).rejects.toMatchObject({ ruleId: "ocr.env.name" });
    await expect(runner({ executable: "powershell.exe", args: [], env: { MUTINY_OCR_LANG: "en-US\0x" }, timeoutMs: 1000 })).rejects.toMatchObject({ ruleId: "ocr.env.value" });
    expect(fake.calls).toHaveLength(0);
  });

  it("builds the same environment on its own, with variable names for a trace", () => {
    const built = buildOcrHelperEnv({ PATH: "/usr/bin", LANG: "C.UTF-8", AWS_SECRET_ACCESS_KEY: SECRET }, "linux", { MUTINY_OCR_MODE: "check_language" });

    expect(built).toEqual({
      outcome: "allow",
      env: { PATH: "/usr/bin", LANG: "C.UTF-8", DO_NOT_TRACK: "1", MUTINY_OCR_MODE: "check_language" },
      passed: ["DO_NOT_TRACK", "LANG", "MUTINY_OCR_MODE", "PATH"],
    });
  });
});
