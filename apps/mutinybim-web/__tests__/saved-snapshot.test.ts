/** @jest-environment node */
import { mkdtemp, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { asRevision } from "@permitzip/bim-kernel";
import { confirmAddress, shareByInvitation } from "../__fixtures__/invitation";
import { createApp } from "../src/app";
import type { WebConfig } from "../src/config";
import { blankModel } from "../src/models";

async function fixture() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "mutiny-saved-snapshot-"));
  const config: WebConfig = {
    port: 0, host: "127.0.0.1", origin: "http://snapshot.example.test", dataDir,
    modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false,
  };
  const app = createApp(config, { editor: false });
  await app.listen();
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const get = (at: string, cookie = "") => fetch(`${base}${at}`, { redirect: "manual", headers: { cookie } });
  const post = (at: string, form: Record<string, string>, cookie = "") => fetch(`${base}${at}`, {
    method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const account = async (email: string, name: string) => {
    const response = await post("/signup", { name, email, password: "example-fixture-passphrase" });
    const cookie = (response.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)?.[0];
    const user = await app.db.userByEmail(email);
    if (response.status !== 303 || !cookie || !user) throw new Error("The test account could not sign in.");
    return { cookie, user, email };
  };
  const model = async (ownerId: string, modelId: string) => {
    // Seed this fixture with the normal stored model and account row. The
    // snapshot route itself runs through the real HTTP login/access checks.
    await app.models.create(modelId, "blank");
    await app.db.createModel({ id: modelId, ownerId, name: "Sample Workshop" });
    return modelId;
  };
  return { app, dataDir, base, config, account, model, get, post };
}

function links(html: string): URL[] {
  return [...html.matchAll(/data-testid="saved-snapshot-recipient-link"[^>]*value="([^"]+)"/g)]
    .map((match) => new URL(match[1] ?? ""));
}

test("a private URL pins a named revision and a current accepted personal grant", async () => {
  const f = await fixture();
  try {
    const owner = await f.account("owner@example.test", "Owner");
    const viewer = await f.account("reviewer@example.test", "Reviewer");
    const other = await f.account("another@example.test", "Other reviewer");
    const unapproved = await f.account("unapproved@example.test", "No grant");
    const modelId = await f.model(owner.user.id, "sample-workshop");
    const host = await f.app.models.host(modelId);
    const saved = await host.registry.saveVersion({ modelId, revision: 0, name: "Ready for review", savedBy: owner.user.id });
    const setup = `/models/${modelId}/saved-snapshots/${saved.versionId}/0/share`;
    const noLinks = await f.get(setup, owner.cookie);
    expect(await noLinks.text()).toContain("No accepted personal shares yet");
    await shareByInvitation(f.base, f.dataDir, { owner: owner.cookie, recipient: viewer.cookie, modelId, email: viewer.email, role: "view" });
    await shareByInvitation(f.base, f.dataDir, { owner: owner.cookie, recipient: other.cookie, modelId, email: other.email, role: "view" });
    confirmAddress(f.dataDir, unapproved.email);
    const pending = await f.post(`/models/${modelId}/share`, { email: unapproved.email, role: "view" }, owner.cookie);
    expect(await pending.text()).toContain("Nothing is shared until they accept.");
    expect(await f.app.db.accessTo(unapproved.user.id, modelId)).toBeNull();
    await f.app.db.setColorScheme(owner.user.id, "light");
    await f.app.db.setColorScheme(viewer.user.id, "dark");

    const options = await f.get(setup, owner.cookie);
    const contents = await options.text();
    expect(options.status).toBe(200);
    expect(contentForTheme(contents, "light")).toBe(true);
    expect(contents).toContain("Ready for review");
    expect(contents).toContain("Saved revision 0");
    expect(contents).not.toContain(unapproved.email);
    const recipientLinks = links(contents);
    expect(recipientLinks).toHaveLength(2);
    const allowed = recipientLinks[0];
    const otherLink = recipientLinks[1];
    if (!allowed || !otherLink) throw new Error("No recipient paths.");
    expect(allowed.origin).toBe(f.config.origin);
    expect(allowed.pathname).not.toBe(otherLink.pathname);

    const moved = await host.main.sequencer.submit({
      idempotencyKey: "snapshot-fixture-level", baseRevision: 0, actor: { id: owner.user.id, name: "Owner", kind: "human" },
      command: { type: "create_level", levelId: "future-level", name: "Unpublished roof level", elevationMm: 3000 },
    });
    expect(moved.status).toBe("committed");
    const viewed = await f.get(allowed.pathname, viewer.cookie);
    const summary = await viewed.text();
    expect(viewed.status).toBe(200);
    expect(viewed.headers.get("cache-control")).toBe("private, no-store");
    expect(viewed.headers.get("referrer-policy")).toBe("no-referrer");
    expect(contentForTheme(summary, "dark")).toBe(true);
    expect(summary).toContain("Private saved snapshot");
    expect(summary).toContain("Saved revision 0");
    expect(summary).toContain("Level 1");
    expect(summary).not.toContain("Unpublished roof level");
    expect(summary).not.toContain("New branch from this version");
    expect(summary).not.toContain(other.email);
    expect((await host.main.store.head()).revision).toBe(1);
    expect((await f.get(otherLink.pathname, other.cookie)).status).toBe(200);
    expect((await f.get(allowed.pathname, other.cookie)).status).toBe(404);
    expect((await f.get(allowed.pathname, owner.cookie)).status).toBe(404);
    expect((await f.get(allowed.pathname, unapproved.cookie)).status).toBe(404);
    expect((await f.get(setup, viewer.cookie)).status).toBe(404);
    expect((await f.get(allowed.pathname.replace("/0/", "/1/"), viewer.cookie)).status).toBe(404);
    const copy = await host.registry.saveVersion({ modelId: `${modelId}~copy`, revision: 0, name: "Copy version", savedBy: owner.user.id });
    expect((await f.get(setup.replace(saved.versionId, copy.versionId), owner.cookie)).status).toBe(404);
    const anonymous = await f.get(allowed.pathname);
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get("location")).toBe(`/login?return_to=${encodeURIComponent(allowed.pathname)}`);
    expect(await anonymous.text()).not.toContain("Ready for review");

    const removed = await f.post(`/models/${modelId}/share/${viewer.user.id}/delete`, {}, owner.cookie);
    expect(removed.status).toBe(200);
    expect((await f.get(allowed.pathname, viewer.cookie)).status).toBe(404);
    await shareByInvitation(f.base, f.dataDir, { owner: owner.cookie, recipient: viewer.cookie, modelId, email: viewer.email, role: "view" });
    expect((await f.get(allowed.pathname, viewer.cookie)).status).toBe(404);
    const fresh = links(await (await f.get(setup, owner.cookie)).text()).find((url) => url.pathname !== otherLink.pathname);
    if (!fresh) throw new Error("No link for the new accepted grant.");
    expect(fresh.pathname).not.toBe(allowed.pathname);
    expect((await f.get(fresh.pathname, viewer.cookie)).status).toBe(200);
    await host.registry.deleteVersion(modelId, saved.versionId);
    expect((await f.get(fresh.pathname, viewer.cookie)).status).toBe(404);
    expect((await f.get(setup, owner.cookie)).status).toBe(404);
  } finally { await f.app.close(); }
}, 60_000);

function contentForTheme(html: string, mode: "light" | "dark"): boolean {
  return html.includes(`data-mutiny-scheme="${mode}"`) && html.includes("--mutiny-surface:");
}

test("incomplete history never falls back to the current model or creates a recipient link", async () => {
  const f = await fixture();
  try {
    const owner = await f.account("owner@example.test", "Owner");
    const modelId = await f.model(owner.user.id, "sample-workshop");
    // Old bare files have a head but no changesets for older versions.
    const old = { ...blankModel(modelId), revision: asRevision(2) };
    await writeFile(path.join(f.dataDir, "models", `${modelId}.json`), JSON.stringify(old));
    const host = await f.app.models.host(modelId);
    const saved = await host.registry.saveVersion({ modelId, revision: 1, name: "Old named version", savedBy: owner.user.id });
    const response = await f.get(`/models/${modelId}/saved-snapshots/${saved.versionId}/1/share`, owner.cookie);
    const text = await response.text();
    expect(response.status).toBe(409);
    expect(text).toContain("The history needed for this saved snapshot is no longer available.");
    expect(links(text)).toHaveLength(0);
    expect((await host.main.store.head()).revision).toBe(2);
  } finally { await f.app.close(); }
}, 60_000);
