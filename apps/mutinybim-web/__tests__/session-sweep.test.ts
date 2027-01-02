/** @jest-environment node */
import { openSupabaseStore } from "../src/db-supabase";
import { SessionWork, sweepSessions } from "../src/session-work";

function session(grantId: string, lastSeen = 100) {
  return { server: {}, grantId, lastSeen };
}

function fixture() {
  const sessions = new Map<string, ReturnType<typeof session>>();
  const work = new SessionWork();
  const close = async (id: string) => { sessions.delete(id); };
  const run = (db: Parameters<typeof sweepSessions>[3]) => sweepSessions(sessions, work, 50, db, close);
  return { sessions, work, run };
}

it("reads only IDs in bounded batches, once per grant across all the sessions", async () => {
  const { sessions, run } = fixture();
  const ids = Array.from({ length: 121 }, (_, n) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`);
  for (const id of ids) for (let i = 0; i < 10; i++) sessions.set(id + i, session(id));
  const lengths: number[] = [];
  const queried: string[] = [];
  const db = openSupabaseStore({
    url: "https://example.invalid", secretKey: "test",
    fetchImpl: async (url) => {
      const request = new URL(String(url));
      expect(request.pathname).toBe("/rest/v1/assistant_grants");
      expect(request.searchParams.get("select")).toBe("id");
      const filter = request.searchParams.get("id") ?? "";
      expect(filter).toMatch(/^in\.\("/);
      expect(request.href.length).toBeLessThan(3000);
      const group: string[] = JSON.parse(`[${filter.slice(4, -1)}]`);
      lengths.push(group.length);
      queried.push(...group);
      return Response.json(group.map(id => ({ id })));
    },
  });
  await run(db);
  expect(queried).toEqual(ids);
  expect(lengths).toEqual([50, 50, 21]);
  expect(sessions.size).toBe(1210);
});

it("closes idle sessions, protects busy sessions and ends even busy work on a revoked grant", async () => {
  const { sessions, work, run } = fixture();
  const busy = session("active", 1);
  const revoked = session("gone", 1);
  work.start(busy.server, "request");
  work.start(revoked.server, "request");
  sessions.set("old", session("idle", 1));
  sessions.set("a", busy);
  sessions.set("b", session("active"));
  sessions.set("c", revoked);
  sessions.set("d", session("gone"));
  const checked: string[] = [];
  await run({ assistantGrantExists: async id => { checked.push(id); return id === "active"; } });
  expect(checked).toEqual(["active", "gone"]);
  expect([...sessions.keys()]).toEqual(["a", "b"]);
});

it("confirms omissions from a capped list and leaves a reconnected session alone", async () => {
  const { sessions, run } = fixture();
  sessions.set("a", session("capped"));
  sessions.set("b", session("revoked"));
  sessions.set("c", session("revoked"));
  const replacement = session("new");
  const single = jest.fn(async (id: string) => id === "capped");
  await run({
    existingAssistantGrantIds: async () => {
      sessions.set("b", replacement);
      return new Set<string>();
    },
    assistantGrantExists: single,
  });
  expect(single).toHaveBeenCalledTimes(2);
  expect(sessions.get("b")).toBe(replacement);
  expect([...sessions.keys()]).toEqual(["a", "b"]);
});

it("leaves active sessions alone on a failed or malformed response and checks afresh next time", async () => {
  const { sessions, run } = fixture();
  const fetchImpl = jest.fn(async () => Response.json([]));
  const db = openSupabaseStore({ url: "https://example.invalid", secretKey: "test", fetchImpl });
  await run(db);
  expect(fetchImpl).not.toHaveBeenCalled();
  sessions.set("active", session("one"));
  fetchImpl.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(Response.json([{}]));
  await expect(run(db)).rejects.toThrow("offline");
  await expect(run(db)).rejects.toThrow("Invalid assistant grant row");
  expect(sessions.size).toBe(1);
  await run(db);
  expect(sessions.size).toBe(0);
});
