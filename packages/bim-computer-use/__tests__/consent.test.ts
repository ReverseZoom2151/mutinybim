/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { PassThrough } from "node:stream";
import { askInTerminal, consentPromptText, consentRequestSchema, createConsentRequest, grantFromAnswer, type ConsentAnswer, type ConsentGrant, type ConsentRequest } from "../src/consent";
import { createPolicy, type Policy } from "../src/policy";

const HOST = "127.0.0.1:3197";
const T0 = 1_000_000;

function policy(overrides: Record<string, unknown> = {}): Policy {
  const made = createPolicy({ mode: "read-only", allowedHosts: [HOST], limits: { maxSteps: 3, maxMillis: 60_000 }, ...overrides });
  if (!made.ok) throw new Error(made.code);
  return made.policy;
}

function terminal(isTTY = true) {
  const input = Object.assign(new PassThrough(), { isTTY });
  const output = new PassThrough();
  let shown = "";
  output.on("data", (chunk: Buffer) => (shown += chunk.toString()));
  return { input, output, shown: () => shown };
}

/** Asks in a fake terminal and types `reply` once the prompt is shown. */
async function ask(request: ConsentRequest, reply: string | null, now = () => T0 + 1_000): Promise<ConsentAnswer> {
  const term = terminal();
  const pending = askInTerminal(request, term, { now });
  if (reply === null) term.input.end();
  else term.input.write(`${reply}\n`);
  const answer = await pending;
  if ("code" in answer) throw new Error(answer.code);
  return answer;
}

async function granted(p: Policy = policy(), options: Parameters<typeof createConsentRequest>[1] = {}): Promise<ConsentGrant> {
  const request = createConsentRequest(p, { now: T0, ...options });
  const made = grantFromAnswer(request, await ask(request, "yes"), p, T0 + 1_000);
  if (!made.ok) throw new Error(made.code);
  return made.grant;
}

const code = (result: { ok: boolean; code?: string }) => (result.ok ? "ok" : result.code);
const asked = (result: ConsentAnswer | { code: string }) => ("code" in result ? result.code : "answered");
const use = (p: Policy, overrides: Record<string, unknown> = {}) => ({ mode: "read-only" as const, policy: p, action: "look" as const, host: HOST, ...overrides });

describe("consent request", () => {
  it("is made from the policy and bound to it by a sha384 digest", () => {
    const p = policy();
    const request = createConsentRequest(p, { now: T0 });
    expect(consentRequestSchema.safeParse(request).success).toBe(true);
    expect(request.digest).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(request.policyDigest).toBe(`sha384:${p.digest}`);
    expect(request.mode).toBe("read-only");
    expect(request.actions).toEqual(["look", "read"]);
    expect(request.allowedHosts).toEqual([HOST]);
    expect(request.expiresAt - request.createdAt).toBe(120_000);
    expect(request.grant.absoluteMillis).toBe(p.limits.maxMillis);
    expect(request.summary).toContain("Nothing is clicked or typed");
  });

  it("uses a fresh nonce, so two requests never share a digest", () => {
    const p = policy();
    const a = createConsentRequest(p, { now: T0 });
    const b = createConsentRequest(p, { now: T0 });
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.digest).not.toBe(b.digest);
  });

  it("refuses a request changed after it was made, or carrying a field the digest does not cover", async () => {
    const p = policy();
    const request = createConsentRequest(p, { now: T0 });
    const answer = await ask(request, "yes");
    expect(code(grantFromAnswer({ ...request, allowedHosts: ["127.0.0.1:9999"] }, answer, p, T0 + 1_000))).toBe("consent_mismatch");
    expect(code(grantFromAnswer({ ...request, actions: ["look", "read", "click"] }, answer, p, T0 + 1_000))).toBe("consent_mismatch");
    expect(code(grantFromAnswer({ ...request, grant: { idleMillis: 1e9, absoluteMillis: 1e9 } }, answer, p, T0 + 1_000))).toBe("consent_mismatch");
    expect(code(grantFromAnswer({ ...request, extra: true }, answer, p, T0 + 1_000))).toBe("consent_mismatch");
    expect(code(grantFromAnswer(request, answer, p, T0 + 1_000))).toBe("ok");
  });
});

describe("the answer", () => {
  it("allows only on yes from the terminal, quoting the exact digest", async () => {
    const p = policy();
    const request = createConsentRequest(p, { now: T0 });
    const answer = await ask(request, " Yes ");
    expect(answer).toMatchObject({ yes: true, requestDigest: request.digest, channel: "terminal", answeredAt: T0 + 1_000 });
    expect(code(grantFromAnswer(request, answer, p, T0 + 1_000))).toBe("ok");
  });

  it("defaults to no: any other reply, or end of input, is a refusal", async () => {
    const p = policy();
    for (const reply of ["", "y", "no", "yes please", "allow", null]) {
      const request = createConsentRequest(p, { now: T0 });
      const answer = await ask(request, reply);
      expect(answer.yes).toBe(false);
      expect(code(grantFromAnswer(request, answer, p, T0 + 1_000))).toBe("consent_declined");
    }
  });

  it("is no when nobody answers before the request expires", async () => {
    const p = policy();
    const request = createConsentRequest(p, { now: Date.now(), ttlMillis: 50 });
    const term = terminal();
    const answer = await askInTerminal(request, term);
    expect("yes" in answer && answer.yes).toBe(false);
  });

  it("is never taken from piped input, a forged object or another request", async () => {
    const p = policy();
    const request = createConsentRequest(p, { now: T0 });
    const piped = terminal(false);
    const refused = askInTerminal(request, piped, { now: () => T0 });
    piped.input.write("yes\n");
    expect(asked(await refused)).toBe("consent_untrusted");

    // The same fields from a file, an environment variable, a tool argument or a model are not an answer.
    const forged: ConsentAnswer = { requestDigest: request.digest, yes: true, answeredAt: T0 + 1_000, channel: "terminal" };
    expect(code(grantFromAnswer(request, forged, p, T0 + 1_000))).toBe("consent_untrusted");
    expect(code(grantFromAnswer(request, JSON.parse(JSON.stringify(await ask(request, "yes"))), p, T0 + 1_000))).toBe("consent_untrusted");

    const other = createConsentRequest(p, { now: T0 });
    expect(code(grantFromAnswer(request, await ask(other, "yes"), p, T0 + 1_000))).toBe("consent_mismatch");
  });

  it("refuses an expired request, before or after it is shown", async () => {
    const p = policy();
    const request = createConsentRequest(p, { now: T0 });
    expect(asked(await askInTerminal(request, terminal(), { now: () => request.expiresAt }))).toBe("consent_expired");
    const answer = await ask(request, "yes");
    expect(code(grantFromAnswer(request, answer, p, request.expiresAt))).toBe("consent_expired");
  });

  it("refuses when the policy changed after the person was asked", async () => {
    const before = policy();
    const request = createConsentRequest(before, { now: T0 });
    const answer = await ask(request, "yes");
    const wider = policy({ limits: { maxSteps: 500, maxMillis: 60_000 } });
    expect(code(grantFromAnswer(request, answer, wider, T0 + 1_000))).toBe("consent_mismatch");
  });

  it("shows the summary we wrote and the full request digest", () => {
    const request = createConsentRequest(policy(), { now: T0 });
    const text = consentPromptText(request, T0);
    expect(text).toContain(request.summary);
    expect(text).toContain(request.digest);
    expect(text).toContain("no answer in 120 s, is no");
  });
});

describe("the grant", () => {
  it("covers the mode, policy, actions and host it was asked for", async () => {
    const p = policy();
    const grant = await granted(p);
    expect(code(grant.check(use(p), T0 + 2_000))).toBe("ok");
    expect(code(grant.check(use(p, { action: "read" }), T0 + 2_000))).toBe("ok");
  });

  it("does not cover another mode: interact and desktop each need their own grant", async () => {
    const p = policy();
    const grant = await granted(p);
    expect(code(grant.check(use(p, { mode: "interact" }), T0 + 2_000))).toBe("grant_not_covering");
    expect(code(grant.check(use(p, { mode: "desktop" }), T0 + 2_000))).toBe("grant_not_covering");
  });

  it("does not cover another policy, action or host", async () => {
    const p = policy();
    const grant = await granted(p);
    expect(code(grant.check(use(policy({ allowedHosts: [HOST, "127.0.0.1:4000"] })), T0 + 2_000))).toBe("grant_not_covering");
    expect(code(grant.check(use(p, { action: "click" }), T0 + 2_000))).toBe("grant_not_covering");
    expect(code(grant.check(use(p, { host: "127.0.0.1:4000" }), T0 + 2_000))).toBe("grant_not_covering");
    expect(code(grant.check(use(p), T0 + 2_000))).toBe("ok");
  });

  it("ends after the idle timeout, and stays ended", async () => {
    const p = policy();
    const grant = await granted(p, { idleMillis: 10_000 });
    expect(code(grant.check(use(p), T0 + 9_000))).toBe("ok");
    expect(code(grant.check(use(p), T0 + 18_000))).toBe("ok");
    expect(code(grant.check(use(p), T0 + 28_000))).toBe("grant_expired");
    expect(grant.isEnded).toBe(true);
    expect(code(grant.check(use(p), T0 + 28_001))).toBe("grant_expired");
  });

  it("ends at the absolute timeout even while in use", async () => {
    const p = policy();
    const grant = await granted(p, { idleMillis: 10_000, absoluteMillis: 30_000 });
    for (let t = T0 + 5_000; t < T0 + 31_000; t += 5_000) expect(code(grant.check(use(p), t))).toBe("ok");
    expect(code(grant.check(use(p), T0 + 31_000))).toBe("grant_expired");
  });

  it("ends if the clock goes backwards", async () => {
    const p = policy();
    const grant = await granted(p);
    expect(code(grant.check(use(p), T0 + 5_000))).toBe("ok");
    expect(code(grant.check(use(p), T0 + 4_000))).toBe("grant_expired");
  });

  it("is revoked by the stop key and never comes back", async () => {
    const p = policy();
    const grant = await granted(p);
    grant.revoke();
    expect(code(grant.check(use(p), T0 + 2_000))).toBe("grant_revoked");
    expect(code(grant.check(use(p), T0 + 3_000))).toBe("grant_revoked");
  });

  it("gives the trace header the request digest, the summary shown and the answer time", async () => {
    const p = policy();
    const request = createConsentRequest(p, { now: T0 });
    const made = grantFromAnswer(request, await ask(request, "yes"), p, T0 + 1_000);
    if (!made.ok) throw new Error(made.code);
    expect(made.grant.header()).toEqual({
      kind: "consent",
      requestDigest: request.digest,
      mode: "read-only",
      policyDigest: request.policyDigest,
      summary: request.summary,
      answeredAt: T0 + 1_000,
      channel: "terminal",
    });
  });
});
