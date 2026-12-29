// SPDX-License-Identifier: Apache-2.0
//
// The CLI runner's trusted channel for consent (#3501): a prompt in the person's own terminal. It asks only when
// input is an interactive terminal, so piped input, a script or a model cannot answer. Only "yes" allows; anything
// else, end of input or no answer before the request expires is no. Answers are remembered here, by identity, so an
// object with the same fields made anywhere else (a file, an environment variable, a tool argument) is not trusted.

import { createInterface } from "node:readline";
import type { ConsentAnswer, ConsentRequest } from "./consent";
import { refuse, type Refusal } from "./refusal";

const issued = new WeakSet<ConsentAnswer>();

/** True only for an answer this module returned. */
export function isTrustedAnswer(answer: unknown): answer is ConsentAnswer {
  return typeof answer === "object" && answer !== null && issued.has(answer as ConsentAnswer);
}

export interface TerminalStreams {
  readonly input: NodeJS.ReadableStream & { readonly isTTY?: boolean };
  readonly output: NodeJS.WritableStream;
}

export interface TerminalPromptOptions {
  readonly now?: () => number;
}

/** What the person sees. Exported so a test can check the summary and the full digest are shown. */
export function consentPromptText(request: ConsentRequest, now: number): string {
  const seconds = Math.max(0, Math.ceil((request.expiresAt - now) / 1000));
  return [
    "",
    `Computer use asks for ${request.mode} mode.`,
    `  ${request.summary}`,
    `  Hosts: ${request.allowedHosts.join(", ")}`,
    `  Actions: ${request.actions.join(", ")}`,
    `  Limits: ${request.limits.maxSteps} steps, ${Math.round(request.limits.maxMillis / 1000)} s; the grant ends after ${Math.round(request.grant.idleMillis / 1000)} s idle or ${Math.round(request.grant.absoluteMillis / 1000)} s in all.`,
    `  Request: ${request.digest}`,
    `Type yes to allow. Anything else, or no answer in ${seconds} s, is no: `,
  ].join("\n");
}

/** Asks once. Returns the person's answer (yes or no), or a refusal when no trusted terminal can be asked. */
export function askInTerminal(request: ConsentRequest, streams: TerminalStreams = { input: process.stdin, output: process.stdout }, options: TerminalPromptOptions = {}): Promise<ConsentAnswer | Refusal> {
  const now = options.now ?? Date.now;
  if (streams.input.isTTY !== true) {
    return Promise.resolve(refuse("consent_untrusted", "consent is asked only in an interactive terminal; piped input is never an answer"));
  }
  const left = request.expiresAt - now();
  if (left <= 0) return Promise.resolve(refuse("consent_expired", "the consent request expired before it was shown"));

  return new Promise((resolve) => {
    const lines = createInterface({ input: streams.input, terminal: false });
    let done = false;
    const finish = (yes: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      const answer: ConsentAnswer = Object.freeze({ requestDigest: request.digest, yes, answeredAt: now(), channel: "terminal" });
      issued.add(answer);
      if (!yes) streams.output.write("Not allowed.\n");
      resolve(answer);
    };
    const timer = setTimeout(() => finish(false), left);
    lines.once("line", (line) => finish(line.trim().toLowerCase() === "yes"));
    lines.once("close", () => finish(false));
    streams.output.write(consentPromptText(request, now()));
  });
}
