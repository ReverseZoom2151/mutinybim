// SPDX-License-Identifier: Apache-2.0

/** This mode opts a new in-memory Showcase into local screen checks only. */
export function disposableDemo(env: NodeJS.ProcessEnv): boolean {
  return env.BIM_DEV_DISPOSABLE_QC === "1" && env.BIM_DEV_MODEL === "showcase" &&
    env.BIM_DEV_EDITOR !== "off" && !env.BIM_DEV_AUTHORITY_URL && !env.BIM_DEV_SIGNIN_URL &&
    env.BIM_DEV_NATIVE_SIGNIN !== "1" && (!env.BIM_DEV_BIND_HOST || env.BIM_DEV_BIND_HOST === "127.0.0.1");
}

interface DemoHead {
  readonly modelId: string;
  readonly revision: number;
  readonly elements: Readonly<Record<string, { readonly kind: string; readonly id: string; readonly deleted?: boolean }>>;
}

/** No names, tokens, server configuration or user data. Any edit invalidates this run. */
export function screenReceipt(run: string, revision: number | null, head: DemoHead, connections: number, sheet: string | null) {
  if (head.modelId !== "showcase-demo" || head.revision !== revision || (connections !== 0 && connections !== 1)) return null;
  let sheetId: string | null = null;
  if (sheet !== null) {
    const matches = Object.values(head.elements).filter(e => e.kind === "sheet" && !e.deleted && "number" in e && e.number === sheet);
    if (matches.length !== 1 || !matches[0]) return null;
    sheetId = matches[0].id;
  }
  return { run, authority: "in-process", model: "showcase-demo", connections, sheetId };
}
