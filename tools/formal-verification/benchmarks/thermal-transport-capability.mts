// SPDX-License-Identifier: Apache-2.0
/**
 * Probe the shipped HTTPS client against single-group local TLS listeners.
 * The only reachable peer is an ephemeral 127.0.0.1 fixture. No worker runs.
 */
import { createPrivateKey, X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, request, type ServerOptions } from "node:https";
import { createSecureContext, TLSSocket } from "node:tls";
import { createThermalWorkerFetch } from "../../../apps/mutinybim-web/src/thermal-fetch.ts";

const LOOPBACK = "127.0.0.1";
const P384 = "secp384r1";
const preferredGroups = ["MLKEM1024", "SecP384r1MLKEM1024", "X25519MLKEM768"] as const;
const TIMEOUT_MS = 5_000;
type Group = typeof preferredGroups[number] | typeof P384;
type Fixture = { readonly cert: string; readonly key: string };
type Reply = { readonly protocol: string | null; readonly cipher: string };
type Attempt =
  | { readonly state: "accepted"; readonly protocol: string; readonly cipher: string }
  | { readonly state: "refused"; readonly code: string };

function failureCode(error: unknown): string {
  const code = error instanceof Error && "code" in error ? error.code : null;
  return typeof code === "string" ? code : "unclassified";
}

function acceptHttp(res: { status: number; read: Promise<unknown> }): Promise<Reply> {
  if (res.status !== 200) throw new Error("The TLS fixture did not return 200.");
  return res.read.then((raw) => {
    if (!raw || typeof raw !== "object" || !("protocol" in raw) || !("cipher" in raw) ||
        typeof raw.protocol !== "string" || typeof raw.cipher !== "string") throw new Error("The fixture did not observe a protocol and cipher.");
    return { protocol: raw.protocol, cipher: raw.cipher };
  });
}

async function attempt(method: () => Promise<Reply>): Promise<Attempt> {
  try {
    const observed = await method();
    return observed.protocol ? { state: "accepted", protocol: observed.protocol, cipher: observed.cipher } : { state: "refused", code: "unobserved_protocol" };
  } catch (error) {
    return { state: "refused", code: failureCode(error) };
  }
}

function explicitlyOffer(url: URL, group: Group, fixture: Fixture, version: "TLSv1.2" | "TLSv1.3" = "TLSv1.3"): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      ca: fixture.cert, ecdhCurve: group, minVersion: version, maxVersion: version,
      agent: false, signal: AbortSignal.timeout(TIMEOUT_MS),
    }, (response) => {
      response.setEncoding("utf8");
      let raw = "";
      response.on("data", (chunk: string) => { raw += chunk; });
      response.on("end", () => void acceptHttp({
        status: response.statusCode ?? 0,
        read: Promise.resolve().then(() => JSON.parse(raw)),
      }).then(resolve, reject));
      response.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

async function fixtureEndpoint<T>(options: ServerOptions, run: (url: URL, getRequests: () => number) => Promise<T>): Promise<T> {
  let requests = 0;
  const server = createServer(options, (req, res) => {
    requests++;
    const peer = req.socket;
    if (!(peer instanceof TLSSocket)) throw new Error("The fixture did not receive a TLS socket.");
    res.setHeader("content-type", "application/json");
    res.setHeader("connection", "close");
    res.end(JSON.stringify({ protocol: peer.getProtocol(), cipher: peer.getCipher().standardName }));
  });
  try {
    await new Promise<void>((ready, reject) => {
      server.once("error", reject);
      server.listen(0, LOOPBACK, () => { server.off("error", reject); ready(); });
    });
    const address = server.address();
    if (!address || typeof address === "string" || address.address !== LOOPBACK) throw new Error("Fixture was not bound to loopback.");
    const url = new URL(`https://${LOOPBACK}:${address.port}/fixture`);
    return await run(url, () => requests);
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

const shipped = createThermalWorkerFetch();
async function shippedTransport(url: URL) {
  const response = await shipped(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  return acceptHttp({ status: response.status, read: response.json() });
}

async function singleGroup(fixture: Fixture, group: Group) {
  const onlyGroup = { ...fixture, ecdhCurve: group, minVersion: "TLSv1.3", maxVersion: "TLSv1.3" } as const;
  try {
    createSecureContext(onlyGroup);
  } catch (error) {
    return { group, state: "unavailable_on_runtime" as const, code: failureCode(error) };
  }
  return fixtureEndpoint(onlyGroup, async (url, requests) => {
    const explicit = await attempt(() => explicitlyOffer(url, group, fixture));
    const shippedClient = await attempt(() => shippedTransport(url));
    // On a preferred-only listener, an explicitly P-384-only client must not
    // send HTTP. This negative control keeps stock classical fallback distinct.
    const unchangedAt = requests();
    const classicalOnly = group === P384 ? null : await attempt(() => explicitlyOffer(url, P384, fixture));
    const disjointOfferRefused = classicalOnly === null ? null : classicalOnly.state === "refused" && requests() === unchangedAt;
    const chosenGroupProven = explicit.state === "accepted" && explicit.protocol === "TLSv1.3" &&
      shippedClient.state === "accepted" && shippedClient.protocol === "TLSv1.3" && disjointOfferRefused !== false;
    return { group, state: chosenGroupProven ? "negotiated_in_loopback" as const : "not_proven" as const, explicit, shippedClient, disjointOfferRefused };
  });
}

async function run(fixture: Fixture) {
  const interim = await singleGroup(fixture, P384);
  const tls12Negative = await fixtureEndpoint({ ...fixture, ecdhCurve: P384, minVersion: "TLSv1.2", maxVersion: "TLSv1.2" },
    async (url, requests) => {
      // Check the negative endpoint actually works before attributing the
      // shipped client's refusal to the protocol floor.
      const fixtureControl = await attempt(() => explicitlyOffer(url, P384, fixture, "TLSv1.2"));
      const countedBeforeShipped = requests();
      const observed = await attempt(() => shippedTransport(url));
      return { fixtureControl, result: observed, applicationRequestsFromShipped: requests() - countedBeforeShipped };
    });
  const approved = [];
  for (const group of preferredGroups) approved.push(await singleGroup(fixture, group));
  const controlsPassed = interim.state === "negotiated_in_loopback" &&
    tls12Negative.fixtureControl.state === "accepted" && tls12Negative.fixtureControl.protocol === "TLSv1.2" &&
    tls12Negative.result.state === "refused" && tls12Negative.applicationRequestsFromShipped === 0;
  return {
    schema: "mutiny-local-thermal-transport-capability/1",
    scope: "loopback_fixture_only",
    runtime: { node: process.version, openssl: process.versions.openssl },
    controlsPassed,
    interimP384: interim,
    tls12Negative,
    approved,
    locallyProvenGroups: controlsPassed ? approved.filter((x) => x.state === "negotiated_in_loopback").map((x) => x.group) : [],
    hostedNegotiation: "not_tested",
  };
}

try {
  const [certPath, keyPath, extra] = process.argv.slice(2);
  if (!certPath || !keyPath || extra !== undefined)
    throw new Error("Usage: node tools/formal-verification/benchmarks/thermal-transport-capability.mts fixture-ca.pem fixture-key.pem");
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("The fixture requires certificate verification.");
  const [cert, key] = await Promise.all([readFile(certPath, "utf8"), readFile(keyPath, "utf8")]);
  const fixture = new X509Certificate(cert);
  const identity = createPrivateKey(key);
  if (!fixture.ca || !fixture.subject.split("\n").includes("CN=MutinyBIM Loopback Fixture") || !fixture.checkIP(LOOPBACK) ||
      identity.asymmetricKeyType !== "rsa" || (identity.asymmetricKeyDetails?.modulusLength ?? 0) < 3072 ||
      !fixture.checkPrivateKey(identity))
    throw new Error("Use a fresh loopback-only self-signed fixture with the documented name and RSA-3072+ key.");
  const result = await run({ cert, key });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (!result.controlsPassed) process.exitCode = 2;
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : "The loopback fixture failed.") + "\n");
  process.exitCode = 1;
}
