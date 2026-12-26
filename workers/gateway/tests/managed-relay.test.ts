import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";

import { handoverRoutes } from "managed-contract/routes";
import { test } from "vitest";

import { bodyLimit } from "../src/request-body.ts";
import { fixture } from "./managed-fixture.ts";

test("a connection per request, no model body inspection, no personal records", async () => {
  const seen: IncomingHttpHeaders[] = [];
  const gate = await fixture(
    createServer((req, res) => {
      seen.push(req.headers);
      res.writeHead(200, { "x-answer": "opaque" });
      req.pipe(res);
    })
  );
  const body = "opaque request";
  const answer = await gate.get("/v1/responses?stream=true", {
    method: "POST",
    headers: {
      "x-forwarded-for": "caller",
      "x-opaque": "preserved",
      authorization: "Bearer fixture",
    },
    body,
  });
  assert.equal(answer.status, 200);
  assert.equal(await answer.text(), body);
  assert.equal(answer.headers.get("x-answer"), "opaque");
  const models = await gate.get("/v1/models");
  assert.equal(models.status, 200);
  await models.text();
  assert.equal(gate.attempts, 2);
  assert.equal(seen[0]?.host, "localhost");
  assert.equal(seen[0]?.["x-forwarded-for"], undefined);
  assert.equal(seen[0]?.["x-opaque"], "preserved");
  assert.equal(seen[0]?.authorization, "Bearer fixture");
  assert.equal(gate.records.length, 2);
  for (const event of gate.records) {
    assert.deepEqual(Object.keys(event).toSorted(), [
      "durationMs",
      "managed",
      "route",
      "status",
    ]);
  }
  assert.partialDeepStrictEqual(gate.records, [
    { managed: true, route: "inference", status: 200 },
    { managed: true, route: "models", status: 200 },
  ]);
});

test("a failed status vetoes before connecting, a failed peer check never retries", async () => {
  const gate = await fixture(createServer());
  gate.state.ready = false;
  const live = await gate.get("/livez");
  assert.equal(live.status, 200);
  const unavailable = await gate.get("/readyz");
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { ready: false });
  await Promise.all(
    [
      "/v1/models",
      "/v1/iii/limits",
      "/pool/v1/other",
      "/access/v1/device/start",
    ].map(async (path) => {
      const answer = await gate.get(path);
      const model = path === "/v1/models";
      assert.equal(answer.status, model ? 503 : 404);
      assert.equal(answer.headers.get("retry-after"), model ? "5" : null);
    })
  );
  assert.equal(gate.attempts, 0);
  gate.state.ready = true;
  gate.state.reachable = false;
  const failed = await gate.get("/v1/models");
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("retry-after"), "5");
  assert.deepEqual(await failed.json(), {
    error: { code: "managed_unavailable" },
  });
  assert.equal(gate.attempts, 1);
  gate.state.reachable = true;
  const restored = await gate.get("/readyz");
  assert.deepEqual(await restored.json(), { ready: true });
  assert.equal(gate.attempts, 2);
});

test("declared oversized model uploads fail before connecting", async () => {
  const gate = await fixture(createServer());
  const response = await gate.raw(
    `POST /v1/responses HTTP/1.1\r\nHost: test\r\nContent-Length: ${bodyLimit + 1}\r\n\r\n`
  );
  assert.match(response, /^HTTP\/1\.1 413 /u);
  assert.equal(gate.attempts, 0);
});

test.each(handoverRoutes)(
  "handover rebuilds $path and filters reply headers",
  async (route) => {
    const seen: string[] = [];
    const fields: string[][] = [];
    const gate = await fixture(
      createServer({ requireHostHeader: false }, (req, res) => {
        seen.push(req.url ?? "");
        fields.push(Object.keys(req.headers).toSorted());
        res.writeHead(200, {
          "x-private": "omitted",
          "cache-control": "no-store",
          "content-type": "application/json",
        });
        req.pipe(res);
      })
    );

    const headers = new Headers({
      "content-type": "application/json",
      "x-extra": "ignored",
    });
    if (route.bearer !== "none") {
      headers.set("authorization", `Bearer ${"a".repeat(43)}`);
    }
    const response = await gate.get(route.path, {
      method: "POST",
      headers,
      body: "{}",
    });
    assert.equal(response.status, 200, route.path);
    assert.equal(await response.text(), "{}");
    assert.equal(response.headers.get("x-private"), null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const expected = ["connection", "content-length", "content-type"];
    if (route.bearer !== "none") {
      expected.unshift("authorization");
    }
    assert.deepEqual(fields.at(-1), expected);
    assert.deepEqual(seen, [route.path]);
    assert.equal(gate.attempts, 1);
    assert.equal(gate.records.length, route.bearer === "tools" ? 0 : 1);
    for (const event of gate.records) {
      assert.partialDeepStrictEqual(event, {
        managed: true,
        route: "access",
        status: 200,
      });
      assert.deepEqual(Object.keys(event).toSorted(), [
        "durationMs",
        "managed",
        "route",
        "status",
      ]);
    }
  }
);

test("control replies over the cap and a cut after a write report an unknown outcome", async () => {
  const gate = await fixture(
    createServer({ requireHostHeader: false }, (req, res) => {
      if (req.url?.endsWith("/start") === true) {
        res.end(Buffer.alloc(16_385));
      } else {
        res.destroy();
      }
    })
  );
  await Promise.all(
    ["/access/v1/device/start", "/access/v1/device/poll"].map(async (path) => {
      const answer = await gate.get(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(answer.status, 502);
    })
  );
  assert.equal(gate.attempts, 2);
});
