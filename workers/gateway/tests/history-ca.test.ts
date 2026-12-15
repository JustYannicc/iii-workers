import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { Server } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { generate } from "selfsigned";
import { beforeAll, afterAll, test } from "vitest";

import { HistoryCaFile } from "../src/environment.ts";
import { HistoryReadFailure } from "../src/history-contract.ts";
import {
  loadHistoryCa,
  managerRequestBudget,
  readManagerPage,
} from "../src/usage/manager-history.ts";

const at = Date.parse("2025-03-01T12:00:00.000Z");
const page = JSON.stringify({
  events: {
    items: [
      {
        timestamp_ms: at,
        model: "fixture-model",
        input_tokens: 100,
        output_tokens: 20,
        cached_tokens: 0,
        cache_read_tokens: 10,
        cache_creation_tokens: 0,
        reasoning_tokens: 4,
        total_tokens: 120,
        failed: false,
      },
    ],
    has_more: false,
    next_before_ms: 0,
    next_before_id: 0,
  },
});
let directory = "";
let caFile = "";
let origin = "";
let server: Server | undefined;

beforeAll(async () => {
  directory = mkdtempSync(path.join(tmpdir(), "gateway-history-ca-"));
  const notBeforeDate = new Date(Date.now() - 60_000);
  const notAfterDate = new Date(Date.now() + 60 * 60_000);
  const authority = await generate(
    [{ name: "commonName", value: "history test root" }],
    {
      algorithm: "sha256",
      keyType: "ec",
      notAfterDate,
      notBeforeDate,
      extensions: [
        { name: "basicConstraints", cA: true, critical: true },
        { name: "keyUsage", keyCertSign: true, cRLSign: true, critical: true },
      ],
    }
  );
  const certificate = await generate(
    [{ name: "commonName", value: "127.0.0.1" }],
    {
      algorithm: "sha256",
      ca: { cert: authority.cert, key: authority.private },
      keyType: "ec",
      notAfterDate,
      notBeforeDate,
      extensions: [
        { name: "basicConstraints", cA: false, critical: true },
        { name: "keyUsage", digitalSignature: true, keyEncipherment: true },
        { name: "extKeyUsage", serverAuth: true },
        {
          name: "subjectAltName",
          altNames: [{ type: 7, ip: "127.0.0.1" }],
        },
      ],
    }
  );
  caFile = path.join(directory, "history-ca.pem");
  writeFileSync(caFile, authority.cert, { mode: 0o600 });
  const listener = createServer(
    { cert: certificate.cert, key: certificate.private },
    (request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(page);
      });
    }
  );
  server = listener;
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = Schema.decodeUnknownSync(
    Schema.Struct({
      address: Schema.String,
      family: Schema.String,
      port: Schema.Int,
    })
  )(listener.address());
  origin = `https://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  if (server !== undefined) {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
  if (directory !== "") {
    rmSync(directory, { force: true, recursive: true });
  }
});

test("the history client trusts its configured private root without changing default fetch trust", async () => {
  const idKey = Redacted.make(Buffer.alloc(32, 1));
  const read = Effect.gen(function* readPage() {
    const ca = yield* loadHistoryCa();
    if (ca === undefined) {
      return yield* Effect.fail(
        new HistoryReadFailure({ message: "The test CA was not loaded." })
      );
    }
    return yield* readManagerPage(
      origin,
      Redacted.make("history-test-key"),
      { from: at - 1, to: at + 1, cursor: null },
      {
        ca,
        maxPageBytes: 1024 * 1024,
        budget: managerRequestBudget(1),
        timeout: 5,
      },
      idKey
    );
  }).pipe(
    Effect.provideService(HistoryCaFile, caFile),
    Effect.provide(FetchHttpClient.layer)
  );
  const history = await Effect.runPromise(Effect.result(read));
  assert.equal(history._tag, "Success");
  if (history._tag === "Success") {
    assert.equal(history.success.refused, false);
    if (!history.success.refused) {
      assert.equal(history.success.events.length, 1);
    }
  }

  const defaultClient = await Effect.runPromise(
    Effect.result(
      HttpClient.execute(
        HttpClientRequest.get(`${origin}/v0/management/monitoring/analytics`)
      ).pipe(Effect.provide(FetchHttpClient.layer))
    )
  );
  assert.equal(defaultClient._tag, "Failure");
});

test("a missing history CA file fails with a typed history error", async () => {
  const result = await Effect.runPromise(
    Effect.result(
      loadHistoryCa().pipe(
        Effect.provideService(
          HistoryCaFile,
          path.join(directory, "missing-history-ca.pem")
        )
      )
    )
  );
  assert.equal(result._tag, "Failure");
  if (result._tag === "Failure") {
    assert.equal(result.failure._tag, "HistoryReadFailure");
    assert.match(result.failure.message, /GATEWAY_HISTORY_CA_FILE/u);
  }
});
