/**
 * @jest-environment node
 *
 * SH-08: the owner's Share page explains who can open a model and why, read
 * only, from the share, team grant and invitation records the app already
 * keeps. A team grant is shown by role and date, never by its name or members.
 */
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { confirmAddress } from "../__fixtures__/invitation";
import { seedTeamShare } from "../__fixtures__/team-share";
import { accessAudit } from "../src/access-audit";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { openSupabaseStore } from "../src/db-supabase";
import type { AnsweredInvitation } from "../src/model-invitations";

let dataDir = "";
let app: App | null = null;
let base = "";

async function start(): Promise<App> {
  const config = (port: number): WebConfig => ({ port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false });
  const probe = createApp(config(0), { editor: false });
  await probe.listen();
  const port = (probe.server.address() as AddressInfo).port;
  await probe.close();
  app = createApp(config(port), { editor: false });
  await app.listen();
  base = `http://127.0.0.1:${port}`;
  return app;
}

function post(pathname: string, form: Record<string, string>, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
}

function get(pathname: string, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { redirect: "manual", headers: { cookie } });
}

async function signUp(email: string, name: string): Promise<string> {
  const response = await post("/signup", { name, email, password: "correct-horse" });
  expect(response.status).toBe(303);
  const raw = response.headers.getSetCookie().find((c) => c.startsWith("mutinybim_session="));
  if (!raw) throw new Error("no session cookie");
  confirmAddress(dataDir, email);
  return raw.split(";")[0] ?? "";
}

async function idOf(email: string): Promise<string> {
  const id = (await app?.db.userByEmail(email))?.id;
  if (!id) throw new Error(`no account for ${email}`);
  return id;
}

function openInvitation(email: string): string {
  const db = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
  try {
    const row = db.prepare("SELECT id FROM model_invitations WHERE email = ? AND state = 'open'").get(email) as { id: string } | undefined;
    if (!row) throw new Error(`no open invitation for ${email}`);
    return row.id;
  } finally { db.close(); }
}

/** The text of one test id's element, tags removed, so assertions read as the page does. */
function section(page: string, testId: string): string {
  const at = page.indexOf(`data-testid="${testId}"`);
  if (at < 0) throw new Error(`the page has no ${testId}`);
  return page.slice(at).replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-access-audit-"));
});
afterEach(async () => {
  await app?.close();
  app = null;
  await rm(dataDir, { recursive: true, force: true });
});

test("the owner sees each way into the model and why, without a team's name or members, and nobody else sees the card", async () => {
  await start();
  const alex = await signUp("alex@example.test", "Alex Owner");
  const bea = await signUp("bea@example.test", "Bea Reviewer");
  const carl = await signUp("carl@example.test", "Carl Decliner");
  const outsider = await signUp("outside@example.test", "Unaffiliated Person");
  await signUp("eve@example.test", "Eve Kept");
  await signUp("tess@example.test", "Tess Teammate");
  await signUp("tim@example.test", "Tim Teamlead");
  const owner = await idOf("alex@example.test");
  const model = "plant-room";
  await app!.db.createModel({ id: model, ownerId: owner, name: "Plant room" });
  const share = `/models/${model}/share`;

  // Bea accepts an invitation; Carl declines one; Dan's is cancelled before anyone answers.
  // The card is on the page, not on form replies, which stay the same however often they're sent.
  expect(await (await post(share, { email: "bea@example.test", role: "view" }, alex)).text()).not.toContain("access-audit");
  expect((await post(`/invitations/${openInvitation("bea@example.test")}/accept`, {}, bea)).status).toBe(303);
  await post(share, { email: "carl@example.test", role: "edit" }, alex);
  expect((await post(`/invitations/${openInvitation("carl@example.test")}/decline`, {}, carl)).status).toBe(303);
  await post(share, { email: "dan@example.test", role: "edit" }, alex);
  await post(`/models/${model}/invitations/${openInvitation("dan@example.test")}/cancel`, {}, alex);
  // Eve's personal share came without an invitation (as one kept through a handover does).
  expect(await app!.db.share({ modelId: model, userId: await idOf("eve@example.test"), role: "edit", invitedBy: owner })).toBe(true);
  // An operator-seeded team grant: Tim's team, with Tess on it.
  seedTeamShare(path.join(dataDir, "accounts.sqlite"), { id: "team-private", name: "Northside Private Team", ownerId: await idOf("tim@example.test"),
    memberId: await idOf("tess@example.test"), modelId: model, role: "edit" });
  await app!.db.files.record({ modelId: model, createdBy: owner, kind: "issued_set", name: "Plant room issue.pdf", contentType: "application/pdf",
    sizeBytes: 10, sha256: "a".repeat(64), revision: 3, createdAt: "2026-12-01T00:00:00.000Z", storageKey: `${model}/issue.pdf` });

  for (const scheme of ["light", "dark"] as const) {
    await app!.db.setColorScheme(owner, scheme);
    const themed = await get(share, alex);
    expect(themed.status).toBe(200);
    expect(themed.headers.get("cache-control")).toBe("no-store");
    const markup = await themed.text();
    expect(markup).toContain('data-mutiny-scheme="' + scheme + '"');
    expect(markup).toContain('data-testid="access-audit"');
  }
  const page = await (await get(share, alex)).text();
  const reasons = section(page, "access-reasons").split("Invitation history")[0] ?? "";
  expect(reasons).toContain("Alex Owner (alex@example.test) Owns this model. Owner");
  expect(reasons).toMatch(/Bea Reviewer \(bea@example\.test\) Personal share since [^.]+\. Last recorded acceptance of your invitation [^.]+\. View only/);
  expect(reasons).toMatch(/Eve Kept \(eve@example\.test\) Personal share since [^.]+\. Can edit/);
  expect(reasons).toMatch(/A team Team access since [^.]+\. Everyone on that team can open the model; its name and members aren.t shown here\. Can edit/);
  expect(section(page, "access-audit")).toContain("Everyone listed can also download the stored file on the model's Files page.");
  const history = section(page, "access-history");
  expect(history).toMatch(/carl@example\.test invited [^·]+· Can edit Declined/);
  expect(history).toMatch(/dan@example\.test invited [^·]+· Can edit Cancelled or replaced/);
  expect(history).toMatch(/bea@example\.test invited [^·]+· View only Accepted/);
  expect(section(page, "access-audit")).toContain("Removed shares and role changes aren't recorded");
  // The card never names the team or its people, and never shows who answered by account.
  for (const hidden of ["Northside Private Team", "Tess Teammate", "tess@example.test", "Tim Teamlead", "tim@example.test", "team-private"]) {
    expect(page).not.toContain(hidden);
  }
  expect(section(page, "access-audit")).not.toContain(await idOf("bea@example.test"));

  // The host refuses before it queries any data for the audit.
  const teamReads = jest.spyOn(app!.db, "teamGrantsOf");
  const invitationReads = jest.spyOn(app!.db.invitations, "answered");
  try {
    for (const [cookie, status] of [[bea, 403], [await signUpAs("tess@example.test"), 403], [outsider, 404], ["", 303]] as const) {
      const denied = await get(share, cookie);
      expect(denied.status).toBe(status);
      const html = await denied.text();
      for (const hidden of ["access-audit", "Northside Private Team", "tim@example.test", "dan@example.test", "Eve Kept"]) {
        expect(html).not.toContain(hidden);
      }
    }
    expect(teamReads).not.toHaveBeenCalled();
    expect(invitationReads).not.toHaveBeenCalled();
  } finally {
    teamReads.mockRestore();
    invitationReads.mockRestore();
  }
});

/** A second session for an account that already exists. */
async function signUpAs(email: string): Promise<string> {
  const response = await post("/login", { email, password: "correct-horse" });
  const raw = response.headers.getSetCookie().find((c) => c.startsWith("mutinybim_session="));
  if (!raw) throw new Error(`no session for ${email}`);
  return raw.split(";")[0] ?? "";
}

test("a personal share gives its own date and latest invitation context, and an answer with no current share adds nobody", () => {
  const answered = (id: string, by: string | null, state: AnsweredInvitation["state"], at: string): AnsweredInvitation =>
    ({ id, email: `${id}@example.test`, role: "view", state, created_at: "2026-12-01T00:00:00.000Z", answered_at: at, answered_by: by });
  const audit = accessAudit({ display_name: "Alex", email: "alex@example.test" },
    [{ grant_id: "g1", user_id: "bea", email: "bea@example.test", display_name: "Bea", role: "edit", created_at: "2026-12-02T00:00:00.000Z" },
      { grant_id: "g2", user_id: "eve", email: "eve@example.test", display_name: "Eve", role: "view", created_at: "2026-12-03T00:00:00.000Z" }],
    [{ role: "view", created_at: "2026-12-04T00:00:00.000Z" }],
    [answered("later", "bea", "accepted", "2026-12-05T00:00:00.000Z"), answered("earlier", "bea", "accepted", "2026-12-02T00:00:00.000Z"),
      answered("gone", "zed", "accepted", "2026-12-01T00:00:00.000Z"), answered("no", "eve", "declined", "2026-12-06T00:00:00.000Z")],
    0);
  expect(audit.reasons).toEqual([
    { kind: "owner", name: "Alex", email: "alex@example.test" },
    { kind: "share", name: "Bea", email: "bea@example.test", role: "edit", since: "2026-12-02T00:00:00.000Z", latestAcceptedAt: "2026-12-05T00:00:00.000Z" },
    { kind: "share", name: "Eve", email: "eve@example.test", role: "view", since: "2026-12-03T00:00:00.000Z" },
    { kind: "team", role: "view", since: "2026-12-04T00:00:00.000Z" },
  ]);
  expect(audit.history).toHaveLength(4);
  expect(JSON.stringify(audit.history)).not.toContain("answered_by");
});

test("the Supabase store reads answered invitations and team grants through PostgREST, role and date only", async () => {
  const seen: string[] = [];
  const store = openSupabaseStore({ url: "https://example-project.supabase.co", secretKey: "test-secret", fetchImpl: async (input) => {
    const url = new URL(String(input));
    seen.push(`${url.pathname}?${url.searchParams.toString()}`);
    if (url.pathname === "/rest/v1/team_shares") return Response.json([{ role: "edit", created_at: "2026-12-01T00:00:00+00:00" }]);
    if (url.pathname === "/rest/v1/model_invitations") {
      return Response.json([{ id: "i-1", email: "bea@example.test", role: "view", state: "accepted", created_at: "2026-11-30T00:00:00+00:00",
        answered_at: "2026-12-01T00:00:00+00:00", answered_by: "bea" }]);
    }
    return Response.json([]);
  } });
  expect(await store.teamGrantsOf("plant")).toEqual([{ role: "edit", created_at: "2026-12-01T00:00:00+00:00" }]);
  expect(await store.invitations.answered("plant", "alex")).toEqual([{ id: "i-1", email: "bea@example.test", role: "view", state: "accepted",
    created_at: "2026-11-30T00:00:00+00:00", answered_at: "2026-12-01T00:00:00+00:00", answered_by: "bea" }]);
  expect(seen).toEqual([
    "/rest/v1/team_shares?select=role%2Ccreated_at&model_id=eq.plant&order=created_at.asc%2Cteam_id.asc",
    "/rest/v1/model_invitations?select=id%2Cemail%2Crole%2Cstate%2Ccreated_at%2Canswered_at%2Canswered_by&model_id=eq.plant&invited_by=eq.alex&state=neq.open&order=answered_at.desc%2Cid&limit=20",
  ]);
});
