// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cert = process.env.MUTINY_TLS_TEST_CERT;
const key = process.env.MUTINY_TLS_TEST_KEY;
const fixture = fileURLToPath(new URL("./thermal-transport-capability.mts", import.meta.url));

function probe(ca: string | null, disabledVerification = false) {
  const env = { ...process.env };
  delete env.NODE_EXTRA_CA_CERTS;
  delete env.NODE_TLS_REJECT_UNAUTHORIZED;
  if (ca !== null) env.NODE_EXTRA_CA_CERTS = ca;
  if (disabledVerification) env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const child = spawnSync(process.execPath, ["--experimental-strip-types", fixture, cert!, key!], {
    env, encoding: "utf8", timeout: 30_000, windowsHide: true,
  });
  if (child.error) throw child.error;
  return child;
}

test("the shipped client enforces its TLS floor and any proved group survives the disjoint-offer control", { skip: !cert || !key }, () => {
  const child = probe(cert!);
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const report = JSON.parse(child.stdout);
  assert.equal(report.controlsPassed, true);
  assert.equal(report.hostedNegotiation, "not_tested");
  assert.equal(report.interimP384.shippedClient.protocol, "TLSv1.3");
  assert.equal(report.tls12Negative.fixtureControl.protocol, "TLSv1.2");
  assert.equal(report.tls12Negative.result.state, "refused");
  assert.equal(report.tls12Negative.applicationRequestsFromShipped, 0);
  assert.deepEqual(report.locallyProvenGroups, report.approved.filter((row: { state: string }) => row.state === "negotiated_in_loopback")
    .map((row: { group: string; shippedClient: { protocol: string }; disjointOfferRefused: boolean }) => {
      assert.equal(row.shippedClient.protocol, "TLSv1.3");
      assert.equal(row.disjointOfferRefused, true);
      return row.group;
    }));
});

test("an untrusted synthetic certificate is not evidence, and disabling certificate verification is refused", { skip: !cert || !key }, () => {
  const untrusted = probe(null);
  assert.equal(untrusted.status, 2, untrusted.stderr || untrusted.stdout);
  const report = JSON.parse(untrusted.stdout);
  assert.equal(report.controlsPassed, false);
  assert.equal(report.interimP384.explicit.state, "accepted");
  assert.equal(report.interimP384.shippedClient.state, "refused");
  assert.deepEqual(report.locallyProvenGroups, []);
  const insecure = probe(null, true);
  assert.equal(insecure.status, 1, insecure.stderr || insecure.stdout);
  assert.match(insecure.stderr, /requires certificate verification/);
});
