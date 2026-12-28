// SPDX-License-Identifier: Apache-2.0
import * as z from "zod";

/** Deliberately omit the normal session endpoint. It can initiate sign-in to another model server. */
export function demoOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || (value !== url.origin && value !== url.origin + "/")) {
    throw new Error("Use a bare http://127.0.0.1:<port> origin for the disposable Showcase.");
  }
  return url.origin;
}

const receiptSchema = z.strictObject({
  run: z.uuid(), authority: z.literal("in-process"), model: z.literal("showcase-demo"),
  connections: z.number().int(), sheetId: z.null(),
});

/** Require an unused disposable server at startup and a single connection to the same unedited Main thereafter. */
export async function checkDemo(base: string, run?: string, navigating = false): Promise<string> {
  const url = demoOrigin(base) + "/debug/showcase-qc";
  const response = await fetch(url, { credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
  if (response.ok && !response.redirected && response.headers.get("content-type")?.startsWith("application/json")) {
    const proof = receiptSchema.safeParse(await response.json());
    if (proof.success && (run === undefined ? proof.data.connections === 0 : (proof.data.connections === 1 || (navigating && proof.data.connections === 0)) && proof.data.run === run)) return proof.data.run;
  }
  throw new Error("Start an unused BIM_DEV_DISPOSABLE_QC=1 Showcase without an external model server.");
}

type ScreenRead = { send(method: string, params?: object): Promise<unknown> };
const frame = z.object({ frameTree: z.object({ frame: z.object({ id: z.string(), loaderId: z.string(), url: z.string() }) }) });
const world = z.object({ executionContextId: z.number() });
const value = z.object({ result: z.object({ value: z.object({
  page: z.string(), open: z.string(), saved: z.boolean(), finder: z.boolean(),
}) }) });

/** Only fixed screen state is read. No page text is returned to the capture process. */
const state = `(() => {
  const root = document.querySelector('[data-testid="building-model-root"]');
  const chip = document.querySelector('[data-testid="building-model-save-state"]');
  const saved = root?.dataset.phase === 'ready' && root.dataset.mutinyIdle !== 'false' &&
    !!chip && /All changes saved/.test(chip.textContent || '');
  const el = document.activeElement;
  const finder = !!el?.matches('input[aria-label="Find a tool"][role="combobox"]:not(:disabled)') &&
    !!el.closest('[role="dialog"]') && !el.closest('[data-mutiny-approval-control]') && el.getClientRects().length > 0;
  return { page: location.href, open: root?.dataset.open || "", saved, finder };
})()`;

export async function readyForScreen(cdp: ScreenRead, base: string, query: string, run: string, nav: { frameId: string; loaderId: string }, typing = false): Promise<boolean> {
  const expected = demoOrigin(base) + "/m/showcase-demo?" + query;
  if (query !== "view=plan" && query !== "view=3d") throw new Error("Unknown Showcase screen.");
  const { frameTree } = frame.parse(await cdp.send("Page.getFrameTree"));
  if (frameTree.frame.url !== expected || frameTree.frame.id !== nav.frameId || frameTree.frame.loaderId !== nav.loaderId) throw new Error("The requested Showcase page changed.");
  const { executionContextId } = world.parse(await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "mutiny-a11y-check" }));
  const response = value.parse(await cdp.send("Runtime.evaluate", { contextId: executionContextId, expression: state, returnByValue: true }));
  const observed = response.result.value;
  if (observed.page !== expected || (typing && !observed.finder)) throw new Error("The editor page or the focused tool search changed.");
  if (!observed.saved || observed.open !== query.slice("view=".length)) return false;
  await checkDemo(base, run);
  return true;
}
