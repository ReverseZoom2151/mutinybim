# Check thermal transport on loopback

The outbound thermal client enforces a TLS 1.3 floor. That setting alone
does not identify a key-establishment group or require a hybrid. The
loopback probe runs the actual client against a fixture that offers exactly
one group at a time. A stock runtime client, explicitly limited to the same
group, confirms what the runtime can do. A disjoint P-384-only offer on the
preferred-group listener must fail before HTTP. The report lists the TLS
cipher separately because the cipher does not identify key establishment.

The checked surfaces have different boundaries:

| Surface | Tracked source | What this probe can establish |
|---|---|---|
| Hosted app, API, MCP and public WebSockets | [Web server](../apps/mutinybim-web/src/app.ts), [Fly config](../apps/mutinybim-web/fly.toml) | The app listens over HTTP inside the host and Fly forces HTTPS ingress. Edge group, CA and each public endpoint remain provider-dependent and untested here. |
| Authority model sync | [Authority server](../services/bim-authority/src/server.ts) | The service upgrades HTTP to WebSocket. A public `wss` termination or intermediate hop is a separate operator verification. |
| Web to remote thermal worker | [Shipped HTTPS client](../apps/mutinybim-web/src/thermal-fetch.ts) | Local TLS 1.3 floor and observed group capability. The deployed destination, TLS terminator and CA are not tested. |
| Thermal worker service or Lambda | [HTTP worker](../services/thermal-worker/src/server.ts), [Lambda handler](../services/thermal-worker/src/lambda.ts) | Local listener/handler does not choose the deployed HTTPS group. Bearer digest comparison is not key exchange. |
| Script runner | [Runner protocol](../packages/bim-script-runner/src/protocol.ts) | The local supervisor uses a request file and child process. There is no network handshake in that boundary. This does not describe any separate hosted control plane. |
| Identity provider, SMTP and external service links | [Web deployment notes](../apps/mutinybim-web/README.md) | These are separately configured connections. Their runtime, peer and proxy must be checked by the owner. |

## Run the fixture

Generate a short-lived test identity in a temporary directory outside
the checkout. It is not a production certificate or a CA to install.
The only network destination the program accepts is an ephemeral
`127.0.0.1` listener. With OpenSSL and Node 22 or newer:

```bash
openssl req -x509 -newkey rsa:3072 -sha384 -nodes -days 2 \
  -subj '/CN=MutinyBIM Loopback Fixture' \
  -addext 'subjectAltName=IP:127.0.0.1' \
  -addext 'basicConstraints=critical,CA:TRUE' \
  -keyout /tmp/fixture-key.pem -out /tmp/fixture-ca.pem
NODE_EXTRA_CA_CERTS=/tmp/fixture-ca.pem node --experimental-strip-types \
  tools/formal-verification/benchmarks/thermal-transport-capability.mts \
  /tmp/fixture-ca.pem /tmp/fixture-key.pem
```

In PowerShell, use your own temporary file paths and set
`$env:NODE_EXTRA_CA_CERTS` before starting Node. Keep it confined to the test
shell. The optional Node tests accept those same temporary paths as
`MUTINY_TLS_TEST_CERT` and `MUTINY_TLS_TEST_KEY`:

```bash
MUTINY_TLS_TEST_CERT=/tmp/fixture-ca.pem MUTINY_TLS_TEST_KEY=/tmp/fixture-key.pem \
  node --experimental-strip-types --test \
  tools/formal-verification/benchmarks/thermal-transport-capability.test.mts
```

An exit status of zero means the controls worked, not that any particular
preferred group is present. Use `locallyProvenGroups` for what the tested
client actually negotiated. The probe never visits a hosted endpoint, starts
a thermal solve, modifies system trust, or certifies the deployment.

## Observed local results

The fixture passed on three Windows runtimes: Node 22.22.3/OpenSSL 3.5.6,
Node 22.23.4/OpenSSL 3.5.9, and Node 24.18.0/OpenSSL 3.5.7. On these builds the
unchanged client negotiated `X25519MLKEM768` against its exclusive listener and
also accepted an interim P-384-only listener. The explicitly configured runtime
client negotiated `MLKEM1024` and `SecP384r1MLKEM1024`, but the shipped client
did not against those exclusive listeners. The TLS 1.2-only fixture worked for
its explicit TLS 1.2 control and the shipped client reached no HTTP handler
there. The untrusted fixture produced no claimed negotiated groups.
