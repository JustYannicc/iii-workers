import assert from "node:assert/strict";
import { createServer } from "node:http";

import { handoverRoutes } from "managed-contract/routes";
import { test } from "vitest";

import { fixture } from "./managed-fixture.ts";

const start = "/access/v1/device/start";
const auth = `Authorization: Bearer ${"a".repeat(43)}\r\n`;
const json = "Content-Type: application/json\r\n";
const request = (path: string, headers: string, method = "POST") =>
  `${method} ${path} HTTP/1.1\r\nHost: test\r\nConnection: close\r\n${headers}\r\n{}`;

test.each(handoverRoutes)(
  "exact method, request target and bounded body on $path",
  async (row) => {
    const gate = await fixture(createServer());
    const headers = json + (row.bearer === "none" ? "" : auth);
    const valid = `${headers}Content-Length: 2\r\n`;
    const [query, options, oversize, badAuth] = await Promise.all([
      gate.raw(request(`${row.path}?`, valid)),
      gate.raw(request(row.path, valid, "OPTIONS")),
      gate.raw(
        request(
          row.path,
          `${headers}Content-Length: ${row.maxBodyBytes + 1}\r\n`
        )
      ),
      gate.raw(
        request(
          row.path,
          `${json + (row.bearer === "none" ? auth : "")}Content-Length: 2\r\n`
        )
      ),
    ]);
    assert.match(query, /^HTTP\/1\.1 404 /u);
    assert.match(options, /^HTTP\/1\.1 404 /u);
    assert.match(oversize, /^HTTP\/1\.1 413 /u);
    assert.match(oversize, /content-type: text\/plain/iu);
    assert.doesNotMatch(oversize, /"error"/u);
    assert.match(badAuth, /^HTTP\/1\.1 400 /u);
    assert.equal(gate.attempts, 0);
  }
);

test.each(["0", "02"])(
  "control length %s is refused before handover",
  async (length) => {
    const gate = await fixture(createServer());
    gate.state.reachable = false;
    const response = await gate.raw(
      `POST ${start} HTTP/1.1\r\nHost: test\r\nConnection: close\r\n${json}Content-Length: ${length}\r\n\r\n${length === "0" ? "" : "{}"}`
    );
    assert.match(response, /^HTTP\/1\.1 400 /u);
    assert.equal(gate.attempts, 0);
  }
);

test("control framing is checked before connecting", async () => {
  const gate = await fixture(createServer());
  const length = "Content-Length: 2\r\n";
  const responses = await Promise.all(
    [
      json,
      length,
      json + json + length,
      `Content-Type: application/json;charset=utf-8\r\n${length}`,
      `${json}Transfer-Encoding: chunked\r\n`,
      ...["Cookie", "Origin", "Sec-Fetch-Site", "X-Api-Key"].map(
        (name) => `${json + length + name}: test\r\n`
      ),
    ].map(async (headers) => await gate.raw(request(start, headers)))
  );
  for (const response of responses) {
    assert.match(response, /^HTTP\/1\.1 400 /u);
  }
  const duplicate = await gate.raw(
    request("/access/v1/keys/issue", json + length + auth + auth)
  );
  assert.match(duplicate, /^HTTP\/1\.1 400 /u);
  assert.equal(gate.attempts, 0);
});

test("a refused peer and excess polls have distinct responses", async () => {
  const gate = await fixture(createServer());
  gate.state.reachable = false;
  const answers = await Promise.all(
    Array.from(
      { length: 6 },
      async () =>
        await gate.get("/access/v1/device/poll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        })
    )
  );
  const slow = answers.filter((answer) => answer.status === 400);
  assert.equal(slow.length, 1);
  assert.deepEqual(await slow[0]?.json(), {
    source: "gateway",
    error: "slow_down",
  });
  assert.ok(
    answers.every((answer) => answer.status === 400 || answer.status === 503)
  );
  assert.ok(gate.attempts <= 5);
});

test("a caller holding four slots leaves room for both sign-ins from another peer", async () => {
  const four = Promise.withResolvers<boolean>();
  const release = Promise.withResolvers<boolean>();
  let count = 0;
  const gate = await fixture(
    createServer({ requireHostHeader: false }, (req, res) => {
      if (req.url === "/access/v1/keys/list") {
        count += 1;
        if (count === 4) {
          four.resolve(true);
        }
        release.promise.then(() => res.end("{}")).catch(() => res.destroy());
      } else {
        res.end("{}");
      }
    }),
    { GATEWAY_MANAGED_TRUSTED_HOP: "127.0.0.1" }
  );
  const send = async (path: string, peer: string) =>
    await gate.get(path, {
      method: "POST",
      body: "{}",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": peer,
        authorization: `Bearer ${"x".repeat(43)}`,
      },
    });
  const held = Array.from(
    { length: 4 },
    async () => await send("/access/v1/keys/list", "192.0.2.1")
  );
  try {
    await four.promise;
    const full = await send("/access/v1/keys/list", "192.0.2.1");
    assert.equal(full.status, 503);
    const recorded = gate.records.length;
    const tools = await send("/access/v1/tools", "192.0.2.1");
    assert.equal(tools.status, 503);
    assert.equal(gate.records.length, recorded);
    const other = await Promise.all(
      [start, "/access/v1/admin/start"].map(
        async (path) =>
          await gate.get(path, {
            method: "POST",
            body: "{}",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": "192.0.2.2",
            },
          })
      )
    );
    assert.deepEqual(
      other.map((answer) => answer.status),
      [200, 200]
    );
    assert.equal(gate.attempts, 6);
  } finally {
    release.resolve(true);
    await Promise.all(held);
  }
});
