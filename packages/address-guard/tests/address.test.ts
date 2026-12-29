import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { checkAddress, isPrivateAddress } from "../src/index.ts";

// Reserved ranges by their first and last numbers, and documentation addresses: none of these
// is anyone's machine.
const NOT_PUBLIC =
  // check-public: allow-next-line reserved ranges and documentation addresses, nobody's machine
  "127.0.0.1 10.0.0.0 10.255.255.255 172.16.0.0 172.31.255.255 192.168.0.0 192.0.0.0 192.0.0.255 169.254.0.0 100.64.0.0 100.127.255.255 0.0.0.0 ::1 fd00::1 fe80::1 ::ffff:10.0.0.0 ::7f00:1 64:ff9b::7f00:1 2002:7f00:1::1 fec0::1 2001:db8::1";
// The documentation ranges stand for public sites; the others are the numbers just outside a
// reserved range, to pin where each range ends.
const PUBLIC =
  // check-public: allow-next-line documentation addresses and the edges of reserved ranges
  "192.0.1.0 192.0.2.1 198.51.100.1 203.0.113.7 3fff::1 100.63.255.255 100.128.0.0 172.15.255.255 172.32.0.0";

test("addresses on this host, private networks and tailnets are private", () => {
  for (const address of NOT_PUBLIC.split(" ")) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of PUBLIC.split(" ")) {
    assert.equal(isPrivateAddress(address), false, address);
  }
});

test("a private address is refused before anything is looked up; allowed when the host says so", async () => {
  const refused = await Effect.runPromise(
    Effect.flip(checkAddress(new URL("http://127.0.0.1/"), false))
  );
  assert.equal(refused.reason, "blocked_address");
  assert.equal(refused.message.includes("127.0.0.1"), true);
  const localhost = await Effect.runPromise(
    // check-public: allow-next-line a name under localhost, which is every machine's own
    Effect.flip(checkAddress(new URL("http://app.localhost/"), false))
  );
  assert.equal(localhost.reason, "blocked_address");
  // The refusal names the host asked for, never an address it stands for.
  assert.equal(
    localhost.message,
    "app.localhost is on this host or a private network. Links there are not opened."
  );
  await Effect.runPromise(checkAddress(new URL("http://127.0.0.1/"), true));
  // A public address given as a number needs no lookup.
  // check-public: allow-next-line a documentation address, nobody's machine
  await Effect.runPromise(checkAddress(new URL("http://203.0.113.7/"), false));
});
