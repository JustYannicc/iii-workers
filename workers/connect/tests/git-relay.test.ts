// connect::git-relay::open and close: for whose worker, for which account and host, and what ends one
// from connect's side: the account taken away, its key refused, another in its place, connect's end.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, ManagedRuntime } from "effect";
import type { WideEvent } from "evlog";
import { call, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { saveAccount, services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { closeGitRelay, openGitRelay } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { closeGitRelayLive, openGitRelayLive } from "../src/git-relay.ts";
import {
  AccountNews,
  accountNewsLayer,
} from "../src/git-relay/account-news.ts";
import { gitRelaysLayer } from "../src/git-relay/relays.ts";
import { asks, BASIC, fixture, gitHost, TOKEN } from "./git-host.ts";
import { makeWorld } from "./harness.ts";

const HOST = "gitlab.example.com";

const forge: Service = {
  api: { base_url: "https://{site}" },
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  git: { user: "oauth2" },
  id: "forge",
  name: "Forge",
  site: { example: "forge.example.com", kind: "host", name: "Address" },
};

const wanted = {
  host: HOST,
  path: "team/engine",
  secret_sha256: fixture.open.request.secret_sha256,
  service: "forge",
};

/** Connect with one account at its own host, asked by the service's worker unless told otherwise. */
const world = async ({
  described = forge,
  worker = "forge",
}: {
  readonly described?: Service;
  readonly worker?: string;
} = {}) => {
  const { asked, host, reach, seen } = await gitHost();
  const events: WideEvent[] = [];
  const made = makeWorld({
    caller: { worker },
    onEvent: (event) => {
      events.push(event);
    },
  });
  const runtime = ManagedRuntime.make(
    serve(openGitRelayLive, closeGitRelayLive).pipe(
      Layer.provideMerge(gitRelaysLayer({ reach })),
      Layer.provideMerge(accountNewsLayer),
      Layer.provideMerge(made.layer)
    )
  );
  let isOver = false;
  const end = async () => {
    if (!isOver) {
      isOver = true;
      await runtime.dispose();
    }
  };
  onTestFinished(end);
  made.secrets.set("FORGE_MAIN_KEY", TOKEN);
  const ready = await runtime.runPromiseExit(
    Effect.gen(function* oneAccount() {
      yield* services.set(described.id, described);
      yield* saveAccount({
        account: "main",
        connected_at: "2026-12-13T00:00:00.000Z",
        identity: { id: "7", name: "ada" },
        on: { forge: `https://${HOST}` },
        scopes: [],
        secret: "secret://FORGE_MAIN_KEY",
        service: "forge",
        site: HOST,
        status: "connected" as const,
      });
    })
  );
  assert.ok(Exit.isSuccess(ready), String(ready));
  const opening = async (
    input: Partial<typeof wanted> & { account?: string } = {}
  ) =>
    await runtime.runPromiseExit(call(openGitRelay, { ...wanted, ...input }));
  const opened = async () => {
    const exit = await opening();
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  const closing = async (id: string) => {
    const exit = await runtime.runPromiseExit(
      call(closeGitRelay, { id, service: "forge" })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value.closed;
  };
  const news = async () => {
    await runtime.runPromise(AccountNews.use(({ tell }) => tell));
  };
  return {
    asked,
    closing,
    end,
    events,
    host,
    made,
    news,
    opened,
    opening,
    seen,
  };
};

const failed = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason?._tag === "Fail", String(exit));
  return reason.error;
};

test("the service's own worker gets a port for that repository, and no word of the token", async () => {
  const { asked, closing, events, opened, seen } = await world();
  const relay = await opened();
  assert.deepEqual(Object.keys(relay).toSorted(), ["account", "id", "port"]);
  assert.equal(relay.account, "main");
  const came = await asks(relay.port);
  assert.equal(came.text, "refs");
  assert.deepEqual(asked, [
    `https://${HOST}/team/engine.git/info/refs?service=git-upload-pack`,
  ]);
  assert.equal(seen[0]?.headers.includes(`Basic ${BASIC}`), true);
  const logged = JSON.stringify(events);
  for (const none of [TOKEN, BASIC, "team/engine", HOST]) {
    assert.ok(!logged.includes(none), none);
  }
  assert.equal(await closing(relay.id), true);
  await assert.rejects(asks(relay.port), "closed once it answered");
  assert.equal(await closing(relay.id), false);
});

test("another worker, and a service that says nothing of Git, get none", async () => {
  const other = await world({ worker: "harness" });
  assert.equal(failed(await other.opening())._tag, "NotOwner");
  const { git: _git, ...plain } = forge;
  const silent = await world({ described: plain });
  assert.equal(failed(await silent.opening())._tag, "RequestRefused");
  assert.equal(other.made.reads + silent.made.reads, 0, "no key was read");
});

test("only the account's own host, and a path of plain names", async () => {
  const { asked, made, opening } = await world();
  const wrong = [
    { host: "gitlab.com" },
    { host: `${HOST}:8443` },
    { host: `x.${HOST}` },
    { host: HOST.toUpperCase() },
    { path: "engine" },
    { path: "team/../../other" },
    { path: "team/engine.git/x?y" },
  ];
  for (const input of wrong) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a worker would
    const failure = failed(await opening(input));
    assert.equal(failure._tag, "RequestRefused", JSON.stringify(input));
  }
  assert.equal(
    failed(await opening({ account: "nobody" }))._tag,
    "AccountNotFound"
  );
  assert.equal(made.reads, 0, "no key was read");
  assert.deepEqual(asked, []);
});

test("a relay ends at once with its account: taken away, waiting for a person, or another by now", async () => {
  const changes = [
    (): undefined => undefined,
    (stored: AccountRecord) => ({
      ...stored,
      status: "needs_sign_in" as const,
    }),
    (stored: AccountRecord) => ({ ...stored, account_id: "another" }),
    (stored: AccountRecord) => ({ ...stored, site: "elsewhere.example.com" }),
  ];
  await Promise.all(
    changes.map(async (change) => {
      const { host, made, news, opened } = await world();
      const { promise: arrived, resolve: arrives } =
        Promise.withResolvers<boolean>();
      // It never answers: only the end of the relay ends this request.
      host.answer = () => {
        arrives(true);
      };
      const { port } = await opened();
      const running = assert.rejects(asks(port), String(change));
      await arrived;
      made.changeAccount("forge", "main", change);
      await news();
      await running;
      await assert.rejects(asks(port), "nothing listens any more");
    })
  );
});

test("a key replaced meanwhile is the one the next request takes", async () => {
  const { made, opened, seen } = await world();
  const { port } = await opened();
  made.secrets.set("FORGE_MAIN_KEY", "glpat-the-next-one");
  const came = await asks(port);
  assert.equal(came.status, 200);
  const next = Buffer.from("oauth2:glpat-the-next-one").toString("base64");
  assert.equal(seen[0]?.headers.includes(`Basic ${next}`), true);
});

test("eight at once and no more; connect's end closes them all", async () => {
  const { end, opened, opening } = await world();
  const relays = await Promise.all(
    Array.from({ length: 8 }, async () => await opened())
  );
  assert.equal(new Set(relays.map(({ port }) => port)).size, 8);
  assert.equal(failed(await opening())._tag, "RequestRefused");
  await end();
  await Promise.all(
    relays.map(async ({ port }) => {
      await assert.rejects(asks(port));
    })
  );
});
