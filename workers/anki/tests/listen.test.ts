// Where the sync server may listen: loopback, or beyond it only on the operator's second word.
// The decision is on the address a value resolves to, so every way of writing "every interface"
// and every LAN or tailnet address is beyond loopback.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";

import { isLoopback, listenAt } from "../src/listen.ts";
import { listeningOf, restartDelay } from "../src/server.ts";

/** The whole decision, as the server makes it: read the value, resolve it, judge the address. */
const decide = async (
  serveListen: string,
  accountPort: number,
  beyondAllowed: boolean
) => await Effect.runPromise(listenAt(serveListen, accountPort, beyondAllowed));

const decideAll = async (values: readonly string[], beyondAllowed: boolean) =>
  await Promise.all(
    values.map(async (value) => await decide(value, 27_701, beyondAllowed))
  );

await test("unset, the server listens on loopback at the account's port", async () => {
  assert.deepEqual(await decide("", 27_701, false), {
    _tag: "Listen",
    beyondLoopback: false,
    host: "127.0.0.1",
    port: 27_701,
  });
});

await test("a port below 1024 stays stopped, whether the account's or named", async () => {
  const cases = [
    ["", 443],
    ["127.0.0.1:443", 27_701],
    ["[::1]:80", 27_701],
  ] as const;
  const decided = await Promise.all(
    cases.map(async ([value, port]) => await decide(value, port, true))
  );
  for (const [index, [value]] of cases.entries()) {
    const one = decided[index];
    assert.equal(one?._tag === "Stopped" && one.code, "privileged_port", value);
    assert.match(one?._tag === "Stopped" ? one.problem : "", /below 1024/u);
  }
});

await test("a value that is not HOST:PORT stays stopped", async () => {
  const values = [
    "localhost",
    "127.0.0.1",
    "::1",
    "fe80::1",
    "[::1:27701",
    "127.0.0.1:0",
    "127.0.0.1:99999",
    "[::1%lo0]:27701",
    "[fe80::1%en0]:27701",
  ];
  const decided = await decideAll(values, true);
  for (const [index, value] of values.entries()) {
    const one = decided[index];
    assert.equal(
      one?._tag === "Stopped" && one.code,
      "listen_unreadable",
      value
    );
  }
});

const LOOPBACK = [
  "127.0.0.1:27701",
  "127.8.9.10:27701",
  "[::1]:27701",
  "[0:0:0:0:0:0:0:1]:27701",
  "[::ffff:127.0.0.1]:27701",
  "localhost:27701",
];

const BEYOND = [
  // Every interface, written every way.
  "0.0.0.0:27701",
  "[::]:27701",
  "[::0]:27701",
  "[0:0::0]:27701",
  "[::ffff:0.0.0.0]:27701",
  "[::0.0.0.0]:27701",
  // A LAN, a tailnet, a public address.
  // check-public: allow-next-line a placeholder LAN address
  "192.168.1.20:27701",
  // check-public: allow-next-line a placeholder LAN address
  "10.0.0.5:27701",
  // check-public: allow-next-line a placeholder tailnet address
  "100.101.102.103:27701",
  // check-public: allow-next-line the tailnet IPv6 prefix, no machine
  "[fd7a:115c:a1e0::1]:27701",
  // check-public: allow-next-line a placeholder LAN address
  "[::ffff:192.168.1.20]:27701",
  // check-public: allow-next-line a public resolver, no machine of ours
  "8.8.8.8:27701",
];

await test("loopback, written any way, listens without the second word", async () => {
  const decided = await decideAll(LOOPBACK, false);
  for (const [index, value] of LOOPBACK.entries()) {
    const one = decided[index];
    assert.equal(one?._tag, "Listen", value);
    assert.equal(one?._tag === "Listen" && one.beyondLoopback, false, value);
  }
});

await test("beyond loopback stays stopped unless ANKI_SERVE_BEYOND_LOOPBACK=1", async () => {
  const refused = await decideAll(BEYOND, false);
  const allowed = await decideAll(BEYOND, true);
  for (const [index, value] of BEYOND.entries()) {
    const no = refused[index];
    const yes = allowed[index];
    assert.equal(no?._tag === "Stopped" && no.code, "beyond_loopback", value);
    assert.match(
      no?._tag === "Stopped" ? no.problem : "",
      /ANKI_SERVE_BEYOND_LOOPBACK=1/u
    );
    assert.equal(yes?._tag === "Listen" && yes.beyondLoopback, true, value);
  }
});

await test("only an address is loopback: names and nonsense are not", () => {
  for (const address of [
    "localhost",
    "",
    "127.0.0.1.5",
    "::ffff:127.0.0.300",
  ]) {
    assert.equal(isLoopback(address), false, address);
  }
});

await test("the server's startup line says where it listens, coloured or not", () => {
  assert.equal(
    listeningOf(
      "\u001B[2m2026-12-12T05:19:25Z\u001B[0m \u001B[32m INFO\u001B[0m listening \u001B[3maddr\u001B[0m\u001B[2m=\u001B[0m127.0.0.1:27999\n"
    ),
    "127.0.0.1:27999"
  );
  assert.equal(listeningOf("INFO listening addr=[::1]:27999"), "[::1]:27999");
  assert.equal(listeningOf("INFO sync starting"), undefined);
});

await test("a server that keeps stopping waits longer each time, an hour at most", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 7, 8, 20].map((stops) => restartDelay(stops) / 60_000),
    [1, 2, 4, 8, 60, 60, 60]
  );
});

await test("a host that resolves to nothing here stays stopped", async () => {
  // RFC 6761 keeps .invalid from ever resolving.
  const nowhere = ["no-such-host", "invalid"].join(".");
  const decided = await decide(`${nowhere}:27701`, 27_701, true);
  assert.equal(decided._tag === "Stopped" && decided.code, "host_unresolved");
});
