// First use goes from the service worker through Connect and back. The server
// answers only on loopback and each case gets its own account store.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Exit, Schema } from "effect";
import type { Layer } from "effect";
import { CurrentInvocation, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { searchLive } from "../../exa/src/functions.ts";
import { exa } from "../../exa/src/service.ts";
import { settings as exaSettings } from "../../exa/src/settings.ts";
import { geocodeLive } from "../../google-maps/src/geocoding.ts";
import {
  airQuality,
  geocoding,
  places,
  routes,
  weather,
} from "../../google-maps/src/service.ts";
import { settings as mapsSettings } from "../../google-maps/src/settings.ts";
import { isServiceAccount } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import {
  listAccountsLive,
  requestLive,
  setDefaultAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import type { World } from "./harness.ts";
import { asAccount, makeWorld, open } from "./harness.ts";

const primary = "synthetic-primary";
const other = "synthetic-other";
const replacement = "synthetic-replacement";

const link = (service: string, key: string, account?: string) =>
  linkNewKeyLive
    .handler(
      account === undefined ? { key, service } : { account, key, service }
    )
    .pipe(Effect.flatMap(asAccount));

interface Reply {
  readonly status: number;
  readonly body: Schema.Json;
}

interface Read {
  readonly path: string;
  readonly method: string;
  readonly key: "header" | "query";
  readonly success: Reply;
  readonly denied: Reply;
  readonly invalid: Reply;
}

const localService = async ({ key, path, method, denied }: Read) => {
  const seen: unknown[] = [];
  let reply = denied;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const sent = {
      header: req.headers["x-api-key"],
      query: url.searchParams.get("key"),
    };
    if (url.pathname !== path || req.method !== method) {
      // Its own check, asked before a request's 401 ends the key, refuses that key the same way.
      const over = reply.status === 401 && sent[key] === primary;
      res.writeHead(over ? 401 : 404).end();
      return;
    }
    seen.push(sent[key]);
    res.writeHead(reply.status, { "content-type": "application/json" });
    res.end(JSON.stringify(reply.body));
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
  });
  await once(server, "listening");
  const address = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
    server.address()
  );
  return {
    origin: `http://127.0.0.1:${address.port}`,
    seen,
    answer: (next: Reply) => {
      reply = next;
    },
  };
};

const register = (worker: string, description: Service, origin: string) =>
  registerServiceLive
    .handler({
      ...description,
      api: { ...description.api, base_url: origin },
    })
    .pipe(
      Effect.provideService(CurrentInvocation, {
        caller: { worker, function: undefined, invocation: undefined },
        functionId: "connect::services::register",
        invocationId: "test",
        recognised: Effect.succeed("recognised" as const),
        within: undefined,
      })
    );

const listed = listAccountsLive
  .handler({})
  .pipe(Effect.map(({ accounts }) => accounts));

const check = async (
  worker: string,
  members: readonly Service[],
  read: Read,
  use: (
    account?: string
  ) => Effect.Effect<
    unknown,
    { readonly _tag: string },
    Layer.Success<World["layer"]>
  >
) => {
  const [service] = members;
  assert.ok(service);
  const api = await localService(read);
  const { run, close } = open(makeWorld({ caller: { worker } }));
  onTestFinished(close);
  const result = await run(
    Effect.gen(function* firstUse() {
      for (const member of members) {
        yield* register(worker, member, api.origin);
      }
      const first = yield* link(service.id, primary);
      const second = yield* link(service.id, other);
      assert.notEqual(first.account, second.account);
      assert.equal(first.key_unchecked, true);
      assert.equal(second.key_unchecked, true);
      assert.deepEqual(
        [...second.services].toSorted(),
        members.map((m) => m.id).toSorted()
      );
      assert.deepEqual(api.seen, []);
      assert.equal(first.default, true);
      assert.equal(second.default, false);
      const initial = yield* use().pipe(Effect.flip);
      assert.equal(initial._tag, "ServiceRefused");
      const denied = yield* use(second.account).pipe(Effect.flip);
      assert.equal(denied._tag, "ServiceRefused");
      assert.equal(
        (yield* listed).find((row) => row.account === second.account)
          ?.key_unchecked,
        true
      );
      api.answer(read.success);
      yield* use(second.account);
      const rows = yield* listed;
      const worked = rows.find((row) => row.account === second.account);
      assert.equal(worked?.status, "connected");
      assert.equal(worked.key_unchecked, undefined);
      assert.equal(
        rows.find((row) => row.account === first.account)?.key_unchecked,
        true
      );
      yield* setDefaultAccountLive.handler({
        service: service.id,
        account: second.account,
      });
      yield* use();
      api.answer(read.invalid);
      const invalid = yield* use(first.account).pipe(Effect.flip);
      assert.equal(invalid._tag, "SignInRequired");
      const refused = (yield* listed).find(
        (row) => row.account === first.account
      );
      assert.equal(refused?.status, "needs_sign_in");
      assert.ok(isServiceAccount(refused));
      assert.match(refused.reason ?? "", /refused the key/u);
      assert.equal(
        refused.reason?.includes("401"),
        read.invalid.status === 401
      );
      const again = yield* link(service.id, replacement, first.account);
      assert.equal(again.account, first.account);
      assert.equal(again.key_unchecked, true);
      api.answer(read.success);
      yield* use(first.account);
      yield* use();
      assert.deepEqual(api.seen, [
        primary,
        other,
        other,
        other,
        primary,
        replacement,
        other,
      ]);
      const after = yield* listed;
      assert.equal(after.length, 2);
      for (const row of after) {
        assert.equal(row.status, "connected");
        assert.equal(row.key_unchecked, undefined);
      }
    }).pipe(Effect.provide(serve(requestLive)))
  );
  assert.ok(Exit.isSuccess(result), String(result));
};

test("Exa replaces a refused key without changing the other account's search", async () => {
  await check(
    "exa",
    [exa.service],
    {
      path: "/search",
      method: "POST",
      key: "header",
      success: { status: 200, body: { results: [] } },
      denied: { status: 403, body: {} },
      invalid: { status: 401, body: { error: "INVALID_API_KEY" } },
    },
    (account) =>
      searchLive
        .handler(
          account === undefined
            ? { query: "example" }
            : { account, query: "example" }
        )
        .pipe(
          Effect.provide(
            exaSettings.of(Schema.decodeUnknownSync(exaSettings.schema)({}))
          )
        )
  );
});

test("Maps links all five services and Geocoding rejects only the invalid key", async () => {
  await check(
    "google-maps",
    [airQuality, geocoding, places, routes, weather].map((kit) => kit.service),
    {
      path: "/maps/api/geocode/json",
      method: "GET",
      key: "query",
      success: { status: 200, body: { status: "ZERO_RESULTS", results: [] } },
      denied: {
        status: 200,
        body: {
          status: "REQUEST_DENIED",
          error_message: "This API project is not authorized to use this API.",
        },
      },
      invalid: {
        status: 200,
        body: {
          status: "REQUEST_DENIED",
          error_message: "The provided API key is invalid.",
        },
      },
    },
    (account) =>
      geocodeLive
        .handler(
          account === undefined
            ? { address: "example" }
            : { account, address: "example" }
        )
        .pipe(
          Effect.provide(
            mapsSettings.of(Schema.decodeUnknownSync(mapsSettings.schema)({}))
          )
        )
  );
});
