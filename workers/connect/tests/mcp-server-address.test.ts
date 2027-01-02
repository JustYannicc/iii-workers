import assert from "node:assert/strict";

import { test } from "vitest";

import {
  accept,
  add,
  address,
  list,
  propose,
  serverWorld,
} from "./mcp-server-world.ts";

test.each([
  ["local command", "address_invalid"],
  ["http://mcp.example.com", "not_https"],
  ["file:///example", "not_https"],
  ["https://user@example.com", "key_in_address"],
  ["https://mcp.example.com/token/example", "key_in_address"],
])("refuses %s before DNS", async (url, code) => {
  const { refused, client, dns } = serverWorld("on");
  assert.equal(await refused(propose(url)), code);
  assert.equal(await refused(add(url)), code);
  assert.deepEqual(dns.calls, []);
  assert.equal(client.writes, 0);
});

test.each([
  "localhost.",
  "sub.localhost.",
  "127.1",
  "2130706433",
  "0x7f000001",
  "0177.0.0.1.",
  "[::1]",
  "[::ffff:127.0.0.1]",
  "[::ffff:7f00:1]",
  "[fe80::1]",
  "[100::1]",
  // check-public: allow-next-line RFC 4193 unique local range
  "[fc00::]",
  // check-public: allow-next-line RFC 6598 shared address range
  "100.64.0.0",
  // check-public: allow-next-line RFC 3927 link-local range
  "169.254.0.0",
  // check-public: allow-next-line RFC 1918 private range
  "10.0.0.0",
])("refuses the non-public host %s without DNS", async (host) => {
  const { refused, client, dns } = serverWorld("on");
  const url = `https://${host}/`;
  assert.equal(await refused(propose(url)), "private_address");
  assert.equal(await refused(add(url)), "private_address");
  assert.deepEqual(dns.calls, []);
  assert.equal(client.writes, 0);
});

test("every resolved address must be public, also with an absolute DNS name", async () => {
  const { dns, client, refused } = serverWorld("on");
  dns.answers.push("::ffff:7f00:1");
  const absolute = "mcp.example.com.";
  assert.equal(
    await refused(add(`https://${absolute}/mcp`)),
    "private_address"
  );
  assert.deepEqual(dns.calls, ["mcp.example.com"]);
  dns.answers = [];
  assert.equal(await refused(add(address)), "cant_check");
  assert.equal(client.writes, 0);
  assert.equal(client.held.size, 0);
});

test.each(["?", "#", "?a=b", "#anything", "?token=example"])(
  "a proposal cannot include %s",
  async (suffix) => {
    const { refused } = serverWorld("on");
    assert.equal(await refused(propose(address + suffix)), "address_invalid");
  }
);

test.each([
  "token",
  "api_key",
  "API-KEY",
  "access%5Ftoken",
  "X-Amz-Signature",
  "password",
])("the page cannot send a key in %s", async (key) => {
  const { refused } = serverWorld("on");
  assert.equal(
    await refused(add(`${address}?${key}=example`)),
    "key_in_address"
  );
});

test("a typed query stays and the fragment goes", async () => {
  const { run, client } = serverWorld("on");
  const { server } = await run(add(`${address}?region=eu#section`));
  assert.equal(client.servers.get(server)?.target, `${address}?region=eu`);
});

test("the host stays in ASCII on the proposal, entry and row", async () => {
  const { client, run, row } = serverWorld("on");
  const international = "mcp.bücher.example";
  const result = await run(propose(`https://${international}/mcp`));
  assert.ok(result.proposed);
  const host = "mcp.xn--bcher-kva.example";
  assert.equal(result.host, host);
  const { proposed } = await run(list);
  assert.equal(proposed?.[0]?.address, `https://${host}/mcp`);
  const added = await run(accept(result.id));
  assert.equal(added.server, "xn--bcher-kva-example-1");
  assert.equal(client.servers.get(added.server)?.target, `https://${host}/mcp`);
  const current = await row();
  assert.equal(current.host, host);
});
