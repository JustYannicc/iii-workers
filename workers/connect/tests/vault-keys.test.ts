// A key of the person's own vault, found and connected by its name: what an agent is told, which
// service a key may go to, and that its value is in no answer, no wide event and no trace. The vault
// is a stand-in answering as onepassword's own contracts say.
import assert from "node:assert/strict";

import type { Layer, Tracer } from "effect";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, CallFailed, CurrentInvocation, serve } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";
import { listKeys, releaseKey } from "onepassword/contracts";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import {
  accountsFromVault,
  findVaultKeys,
  useVaultKey,
} from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import {
  accountsFromVaultLive,
  listAccountsLive,
  renameAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { answersTo, isFor } from "../src/vault-key-match.ts";
import {
  findVaultKeysLive,
  MOST_FOUND,
  useVaultKeyLive,
} from "../src/vault-keys.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import { recordingTracer } from "./listed-world.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const API = provider.service.api.base_url;
const KEY = "k-canary-0123456789abcdef";

const notes: Service = {
  api: { base_url: API },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};
/** Nobody can say whose its key is, so only the key itself tells two accounts apart. */
const plain: Service = {
  api: { base_url: API },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://plain.example.net/keys" } },
  id: "plain",
  name: "Plain",
};

interface Item {
  /** What the item says once it is opened, when it changed since it was listed. */
  readonly now?: {
    readonly title?: string;
    readonly websites?: readonly string[];
  };
  readonly title: string;
  readonly value?: string;
  readonly websites?: readonly string[];
}

/** What the vault says of an item. */
const factsOf = ({ title, websites = [] }: Item) => ({ title, websites });
const titled = (title: string) => ({ title, websites: [] });

/** Connect beside a vault holding these items, called from outside as an agent's harness calls. */
const world = (
  items: readonly Item[],
  {
    also = [],
    failsOwnerRead,
    lateAccount = false,
    movedMeanwhile,
    owner,
    tracer,
    vault = "answers",
  }: {
    readonly also?: readonly Service[];
    readonly vault?: "answers" | "down" | "forbidden" | "off";
    /** Described anew, as here, while the vault hands out a key. */
    readonly movedMeanwhile?: Service;
    /** Which read of who owns a service, counted from when the key is out, gets no answer. */
    readonly failsOwnerRead?: number;
    /** The write of the account gets no answer, and arrives only with `arrives`. */
    readonly lateAccount?: boolean;
    /** The worker that registers the services of `also`; each its own unless given. */
    readonly owner?: string;
    /** Records what the calls and the functions behind them trace. */
    readonly tracer?: Tracer.Tracer;
  } = {}
) => {
  const events: WideEvent[] = [];
  const asked: string[] = [];
  let ownerReads = 0;
  let late: Effect.Effect<unknown, unknown> = Effect.die("nothing was late");
  const made = makeWorld(
    {
      caller: { worker: "harness" },
      onEvent: (event) => {
        events.push(event);
      },
    },
    ({ functionId, payload }, proceed) => {
      if (
        asked.includes(releaseKey.id) &&
        functionId === stateGet.id &&
        inScope("connect.service-owners")(payload)
      ) {
        ownerReads += 1;
        if (ownerReads === failsOwnerRead) {
          return Effect.fail(
            new CallFailed({
              code: "invocation_failed",
              functionId,
              message: "state is away",
            })
          );
        }
      }
      if (
        lateAccount &&
        functionId === stateSwap.id &&
        inScope("connect.accounts")(payload)
      ) {
        late = proceed;
        return Effect.die(new Error("state did not answer in time"));
      }
      if (functionId !== listKeys.id && functionId !== releaseKey.id) {
        return proceed;
      }
      asked.push(functionId);
      if (vault === "down") {
        return Effect.succeed({
          error: { code: "ONEPASSWORD_UNAVAILABLE", message: "vault-words" },
        });
      }
      if (vault === "off") {
        return Effect.succeed({
          error: { code: "KEYS_NOT_OFFERED", message: "vault-words" },
        });
      }
      if (vault === "forbidden") {
        return Effect.succeed({
          error: { code: "KEYS_FORBIDDEN", message: "vault-words" },
        });
      }
      if (functionId === listKeys.id) {
        return Effect.succeed({
          keys: items.map((item, index) => ({
            id: `i${index}`,
            ...factsOf(item),
          })),
        });
      }
      const { id } = Schema.decodeUnknownSync(
        Schema.Struct({ id: Schema.String })
      )(payload);
      const item = items[Number(id.slice(1))];
      const answer =
        item?.value === undefined
          ? { error: { code: "VALUE_MISSING", message: "vault-words" } }
          : { ...factsOf({ ...item, ...item.now }), value: item.value };
      return Effect.promise(async () => {
        if (movedMeanwhile !== undefined) {
          await opened.run(services.set(movedMeanwhile.id, movedMeanwhile));
        }
        return answer;
      });
    }
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof made.layer>>
  ) =>
    await opened.run(
      Effect.gen(function* registered() {
        for (const service of [notes, plain, ...also]) {
          yield* registerServiceLive.handler(service).pipe(
            Effect.provideService(CurrentInvocation, {
              caller: {
                function: undefined,
                invocation: undefined,
                worker: also.includes(service)
                  ? (owner ?? service.id)
                  : service.id,
              },
              functionId: "connect::services::register",
              invocationId: "test",
              within: undefined,
            })
          );
        }
        const served = effect.pipe(
          Effect.provide(
            serve(accountsFromVaultLive, findVaultKeysLive, useVaultKeyLive)
          )
        );
        return yield* tracer === undefined
          ? served
          : served.pipe(Effect.withTracer(tracer));
      })
    );
  const arrives = async () => await opened.run(late);
  return { arrives, asked, events, made, run };
};

const find = (query: string) => call(findVaultKeys, { query });
const use = (name: string, service = "notes") =>
  call(useVaultKey, { name, service });

/** What a refused call said, in connect's words. */
const wordsOf = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isFailure(exit), "it was refused");
  return JSON.stringify(
    Option.getOrUndefined(Cause.findErrorOption(exit.cause))
  );
};

test("a search answers names and the services each is for, never a value", async () => {
  const { asked, events, run } = world([
    { title: "Notes API key", value: KEY },
    { title: "Work", value: KEY, websites: ["https://plain.example.net/keys"] },
    { title: "Something else", value: KEY },
  ]);
  const exit = await run(
    Effect.all([find("notes"), find("EXAMPLE plain"), find("nothing")])
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, [
    { keys: [{ name: "Notes API key", services: ["notes"] }], more: false },
    { keys: [{ name: "Work", services: ["plain"] }], more: false },
    { keys: [], more: false },
  ]);
  assert.equal(asked.includes(releaseKey.id), false, "no item was opened");
  const said = JSON.stringify([exit.value, events]);
  assert.equal(said.includes(KEY), false);
  assert.equal(JSON.stringify(events).includes("Notes API key"), false);
});

test("a search answers at most twenty names, and says there are more", async () => {
  const { run } = world(
    Array.from({ length: MOST_FOUND + 1 }, (_, index) => ({
      title: `Notes ${index}`,
    }))
  );
  const exit = await run(find("notes"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.keys.length, MOST_FOUND);
  assert.equal(exit.value.more, true);
});

test("a key is connected by its name: connect keeps it, and the caller gets the account's name alone", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const { events, made, run } = world([{ title: "Notes API key", value: KEY }]);
  const exit = await run(use("Notes API key"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    account: "ada-example-com",
    service: "notes",
  });
  const kept = [...made.secrets].filter(([, value]) => value === KEY);
  assert.equal(kept.length, 1);
  assert.match(kept[0]?.[0] ?? "", /^NOTES_KEY_/u);
  const written = JSON.stringify([
    events,
    made.events,
    made.records("connect.accounts"),
  ]);
  assert.equal(written.includes(KEY), false);
  assert.equal(JSON.stringify(events).includes("Notes API key"), false);
});

test("no trace holds a key, the item's name or what was looked for, whether the service takes the key or not", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const { traced, tracer } = recordingTracer();
  const { run } = world(
    [
      { title: "Notes API key", value: KEY },
      { title: "Notes", value: "k-refused-canary" },
    ],
    { tracer }
  );
  const exit = await run(
    Effect.gen(function* searchedAndUsed() {
      yield* find("notes api");
      yield* use("Notes API key");
      return yield* Effect.exit(use("Notes"));
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isFailure(exit.value), "the service refused the second key");
  const all = traced.join("\n");
  // The requests that carried the keys are among what was traced.
  assert.equal(all.split("span GET (client)").length - 1, 2, all);
  for (const hidden of [KEY, "k-refused-canary", "Notes API", "notes api"]) {
    assert.equal(all.includes(hidden), false, hidden);
  }
});

const fromVault = Effect.map(accountsFromVaultLive.handler({}), (answer) =>
  answer.accounts.map(({ account, item, service }) => [service, account, item])
);

test("connect's own page alone is told which item an account came from, until it is given another key", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  provider.keys.set("k-pasted", { email: "ada@example.com", id: "u-ada" });
  const { events, run } = world([{ title: "Notes API key", value: KEY }]);
  const exit = await run(
    Effect.gen(function* fromTheVault() {
      const { account } = yield* use("Notes API key");
      const page = yield* fromVault;
      // The list is the same for everyone, and any worker may observe it.
      const list = yield* listAccountsLive.handler({}).pipe(
        Effect.provideService(CurrentInvocation, {
          caller: {
            function: undefined,
            invocation: undefined,
            worker: "browser:console-1",
          },
          functionId: "connect::accounts::list",
          invocationId: "test",
          within: undefined,
        })
      );
      const agent = yield* Effect.exit(call(accountsFromVault, {}));
      yield* renameAccountLive.handler({ account, service: "notes", to: "me" });
      const renamed = yield* fromVault;
      yield* linkNewKeyLive.handler({
        account: "me",
        key: "k-pasted",
        service: "notes",
      });
      const replaced = yield* fromVault;
      return { agent, list, page, renamed, replaced };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { agent, list, ...told } = exit.value;
  assert.deepEqual(told, {
    page: [["notes", "ada-example-com", "Notes API key"]],
    // By the stored name, which a rename leaves.
    renamed: [["notes", "ada-example-com", "Notes API key"]],
    replaced: [],
  });
  assert.equal(list.accounts.length, 1);
  assert.equal(JSON.stringify(list).includes("Notes API key"), false);
  assert.ok(Exit.isFailure(agent), "an agent is refused");
  assert.equal(accountsFromVault.observable, false);
  assert.equal(JSON.stringify(events).includes("Notes API key"), false);
});

test("asked again, it answers the same account and keeps no second copy", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world([{ title: "Plain", value: KEY }]);
  const exit = await run(
    Effect.all([use("Plain", "plain"), use("Plain", "plain")], {
      concurrency: 2,
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value[0], exit.value[1]);
  assert.equal(
    [...made.secrets.values()].filter((value) => value === KEY).length,
    1
  );
});

test.each([
  ["a website of another service", ["https://plain.example.net"]],
  ["a website that cannot be read", ["::"]],
])(
  "an item with %s is not sent to the service its title names",
  async (_, websites) => {
    provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
    const before = provider.headers.length;
    const { made, run } = world([
      { title: "Notes API key", value: KEY, websites },
    ]);
    const exit = await run(use("Notes API key"));
    assert.match(wordsOf(exit), /vault-keys\.not-for-service/u);
    assert.equal(provider.headers.length, before, "nothing was sent");
    assert.equal([...made.secrets.values()].includes(KEY), false);
  }
);

test("a name nobody has, one two items share, and an item without a key are each said", async () => {
  const { run } = world([
    { title: "Notes token", value: KEY },
    { title: "Notes token", value: KEY },
    { title: "Notes" },
  ]);
  assert.match(
    wordsOf(await run(use("notes token"))),
    /vault-keys\.not-found/u
  );
  assert.match(
    wordsOf(await run(use("Notes token"))),
    /vault-keys\.ambiguous/u
  );
  assert.match(wordsOf(await run(use("Notes"))), /vault-keys\.empty/u);
});

test("a key the service refuses leaves nothing behind, and is not repeated", async () => {
  const { events, made, run } = world([
    { title: "Notes", value: "k-refused-canary" },
  ]);
  const words = wordsOf(await run(use("Notes")));
  assert.match(words, /keys\.refused-401/u);
  assert.equal(
    JSON.stringify([words, events]).includes("k-refused-canary"),
    false
  );
  assert.equal([...made.secrets.values()].includes("k-refused-canary"), false);
});

test("an account whose write arrives after the call broke off still has its key", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const { arrives, made, run } = world([{ title: "Notes", value: KEY }], {
    lateAccount: true,
  });
  const exit = await run(use("Notes"));
  assert.ok(Exit.isFailure(exit), String(exit));
  assert.equal(made.records("connect.accounts").length, 0);
  assert.ok(Exit.isSuccess(await arrives()));
  assert.equal(made.records("connect.accounts").length, 1);
  assert.equal([...made.secrets.values()].includes(KEY), true);
});

test("a key the store kept without saying so is taken out again, and its name with it", async () => {
  const { made, run } = world([{ title: "Notes", value: KEY }]);
  made.loseNextAnswer = true;
  assert.match(wordsOf(await run(use("Notes"))), /keys\.store-refused/u);
  assert.equal([...made.secrets.values()].includes(KEY), false);
  assert.equal(made.records("connect.key-bindings").length, 0);
});

test("a vault that does not answer is said without its words", async () => {
  const { run } = world([], { vault: "down" });
  const said = [
    wordsOf(await run(find("notes"))),
    wordsOf(await run(use("Notes"))),
  ];
  for (const words of said) {
    assert.match(words, /vault-keys\.unreachable/u);
    assert.equal(words.includes("vault-words"), false);
  }
});

test("a vault that does not know connect yet blames neither its token nor its vault", async () => {
  const { run } = world([], { vault: "forbidden" });
  const words = wordsOf(await run(find("notes")));
  assert.match(words, /vault-keys\.not-known/u);
  assert.equal(words.includes("vault-words"), false);
});

test("while the person has not turned it on, a search says so", async () => {
  const { run } = world([], { vault: "off" });
  assert.match(wordsOf(await run(find("notes"))), /vault-keys\.off/u);
});

const desk: Service = {
  api: { base_url: "https://{site}.example.com/api" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "desk",
  name: "Desk",
  site: { example: "acme", kind: "label", name: "Your subdomain" },
};

test("a service at each account's own address takes only an item that names that very host", () => {
  const key = { title: "Desk", websites: ["https://acme.example.com/agent"] };
  assert.equal(isFor(key, desk, [desk], "acme"), true);
  assert.equal(isFor(key, desk, [desk], "evil"), false);
  assert.equal(isFor(key, desk, [desk]), false);
  assert.equal(isFor(titled("Desk"), desk, [desk], "acme"), false);
});

test("where a client's token comes from has to be named too, when the caller chooses it", () => {
  const machine: Service = {
    api: { base_url: "https://api.example.com" },
    auth: {
      token_endpoint: "https://{site}/oauth/token",
      type: "client_credentials",
    },
    id: "machine",
    name: "Machine",
    site: { example: "id.example.com", kind: "host", name: "Your address" },
  };
  const key = { title: "Machine", websites: ["https://api.example.com"] };
  assert.equal(isFor(key, machine, [machine], "evil.example.org"), false);
  const own = { ...key, websites: ["https://id.example.com"] };
  assert.equal(isFor(own, machine, [machine], "id.example.com"), false);
  const both = { ...key, websites: [...key.websites, ...own.websites] };
  assert.equal(isFor(both, machine, [machine], "id.example.com"), true);
});

test("a title counts only when it is the service's name, beside words that name nobody", () => {
  const maps: Service = { ...plain, id: "notes-maps", name: "Notes Maps" };
  const known = [notes, maps, plain];
  for (const title of ["Notes", "NOTES API key", "My personal Notes token"]) {
    assert.equal(isFor(titled(title), notes, known), true, title);
  }
  assert.equal(isFor(titled("Notes Maps key"), maps, known), true);
  for (const title of [
    "Notes Maps key",
    "Cloudflare token for Notes DNS",
    "Notes and Plain",
    "Footnotes",
    "API key",
    "",
  ]) {
    assert.equal(isFor(titled(title), notes, known), false, title);
  }
});

test("on a domain many products share, only the product's own host counts", () => {
  const maps: Service = {
    ...plain,
    api: { base_url: "https://places.googleapis.com" },
    connecting: { key_from: { url: "https://console.cloud.google.com/maps" } },
    id: "maps",
    name: "Maps",
  };
  const at = (website: string) =>
    isFor({ title: "x", websites: [website] }, maps, [maps]);
  assert.equal(at("https://console.cloud.google.com"), true);
  assert.equal(at("places.googleapis.com"), true);
  assert.equal(at("https://aistudio.google.com/apikey"), false);
  assert.equal(at("https://generativelanguage.googleapis.com"), false);
});

test("every word asked for has to be in the name or a website's host, and the rest of an address is not searched", () => {
  const address = new URL("https://notes.example.com/services/T0CANARY?k=s3");
  address.username = "sam";
  address.password = "hunter2";
  const key = { title: "Notes API key", websites: [address.href] };
  assert.equal(answersTo(key, "api NOTES"), true);
  assert.equal(answersTo(key, "notes.example"), true);
  assert.equal(answersTo(key, "notes plain"), false);
  assert.equal(answersTo(key, "%"), false);
  for (const hidden of ["hunter2", "sam", "services", "t0canary", "s3"]) {
    assert.equal(answersTo(key, `notes ${hidden}`), false, hidden);
  }
});

test("a site nobody could have is refused before the vault is asked, and one a service does not take changes nothing", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const { asked, made, run } = world([{ title: "Plain", value: KEY }], {
    also: [desk],
  });
  for (const site of ["a b", "[", "%", "acme/.."]) {
    // oxlint-disable-next-line no-await-in-loop -- one engine, each call's refusal by itself
    const exit = await run(
      call(useVaultKey, { name: "Plain", service: "desk", site })
    );
    assert.match(wordsOf(exit), /sites\.not-a-site/u, site);
  }
  assert.deepEqual(asked, []);
  const exit = await run(
    Effect.forEach(["x", "y"], (site) =>
      call(useVaultKey, { name: "Plain", service: "plain", site })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value[0], exit.value[1]);
  assert.equal(
    [...made.secrets.values()].filter((value) => value === KEY).length,
    1
  );
});

const found = (title: string, query: string) => answersTo(titled(title), query);

test("a key is looked for as a person says it", () => {
  assert.equal(found("Notes API key", "API key for Notes"), true);
  assert.equal(found("Notes", "notes api key"), true);
  assert.equal(found("Notes token", "notes key"), true);
  assert.equal(found("Open Notes", "OpenNotes"), true);
  assert.equal(found("OpenNotes", "open notes"), true);
  assert.equal(found("Notes API key", "api key"), true);
  assert.equal(found("Plain API key", "API key for Notes"), false);
});

test("a title is a service's name however it is spaced, and its id counts when another sign-in has the name", () => {
  const web: Service = {
    ...plain,
    auth: { site: "https://moon.example.com", type: "web_session" },
    id: "moon",
    name: "Moon",
  };
  const api: Service = { ...plain, id: "moon-api", name: "Moon Plus calendar" };
  assert.equal(isFor(titled("Moon API key"), api, [web, api]), true);
  const joined: Service = { ...plain, id: "simplenotes", name: "SimpleNotes" };
  assert.equal(isFor(titled("Simple Notes key"), joined, [joined]), true);
});

test("an item is judged as it is when its key is read, not as it was listed", async () => {
  const before = provider.headers.length;
  const moved = [
    { websites: ["https://bank.example.org"] },
    { title: "Something else" },
  ];
  for (const now of moved) {
    const { run } = world([{ now, title: "Notes", value: KEY }]);
    // oxlint-disable-next-line no-await-in-loop -- a world of its own each
    const words = wordsOf(await run(use("Notes")));
    assert.match(words, /vault-keys\.not-for-service/u);
  }
  assert.equal(provider.headers.length, before, "nothing was sent");
});

test("a key's own hostname may say what its title does not", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const { run } = world([
    { now: { websites: [API] }, title: "Work scraping", value: KEY },
  ]);
  const exit = await run(use("Work scraping"));
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("another key of a person who is connected is refused, and says who replaces it", async () => {
  provider.keys.set("k-old", { email: "ada@example.com", id: "u-ada" });
  provider.keys.set("k-new", { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world([
    { title: "Notes", value: "k-old" },
    { title: "Notes key", value: "k-new" },
  ]);
  assert.ok(Exit.isSuccess(await run(use("Notes"))));
  assert.match(
    wordsOf(await run(use("Notes key"))),
    /vault-keys\.another-key/u
  );
  assert.equal([...made.secrets.values()].includes("k-new"), false);
});

test("where nobody can say whose a key is, an account that waits for a new one is not left beside a second", async () => {
  provider.keys.set("k-old", { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world([
    { title: "Plain", value: "k-old" },
    { title: "Plain key", value: "k-new" },
  ]);
  const first = await run(use("Plain", "plain"));
  assert.ok(Exit.isSuccess(first), String(first));
  made.changeAccount("plain", first.value.account, (stored) => ({
    ...stored,
    status: "needs_sign_in",
  }));
  assert.match(
    wordsOf(await run(use("Plain key", "plain"))),
    /vault-keys\.another-key/u
  );
});

test("space around a key or a name is left out, and what cannot be a key is not sent", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world([
    { title: "Notes ", value: ` ${KEY}\n` },
    { title: "Notes key", value: `${KEY}\n${KEY}` },
    { title: "Notes token", value: "k".repeat(5000) },
  ]);
  assert.ok(Exit.isSuccess(await run(use("Notes"))));
  assert.equal([...made.secrets.values()].includes(KEY), true);
  const before = provider.headers.length;
  assert.match(wordsOf(await run(use("Notes key"))), /vault-keys\.not-a-key/u);
  assert.match(
    wordsOf(await run(use("Notes token"))),
    /vault-keys\.not-a-key/u
  );
  assert.equal(provider.headers.length, before, "nothing was sent");
});

test("a service that signs in, and a suite whoever runs the server declared, are the person's to connect", async () => {
  const suite = { id: "pair", name: "Pair" };
  const first: Service = { ...plain, id: "pair-one", name: "Pair One", suite };
  const second: Service = { ...plain, id: "pair-two", name: "Pair Two", suite };
  const declared = {
    entries: judge([{ description: first, owner: "pair-one" }], true),
    file: "read" as const,
    loopback: true,
    outcomes: new Map(),
    suiteRefused: new Map(),
    workerRefused: new Set<string>(),
  };
  const { asked, run } = world([{ title: "Pair", value: KEY }], {
    also: [provider.service, second],
  });
  const signsIn = await run(use("Pair", provider.service.id));
  assert.match(wordsOf(signsIn), /vault-keys\.takes-no-key/u);
  const closed = await run(
    useVaultKeyLive
      .handler({ name: "Pair", service: "pair-two" })
      .pipe(Effect.provideService(Declared, declared))
  );
  assert.match(wordsOf(closed), /vault-keys\.on-the-page/u);
  assert.deepEqual(asked, [], "the vault was not asked");
});

test("an address of the service that is fixed has to be named too, when the caller chooses the other", async () => {
  // The caller gives the item's own host as the site; the identity check is at another company's.
  const mixed: Service = {
    ...notes,
    api: { base_url: "https://{site}" },
    id: "mixed",
    identity: { id: "id", name: "email", url: `${API}/api/me` },
    name: "Mixed",
    site: { example: "api.example.com", kind: "host", name: "Your address" },
  };
  const before = provider.headers.length;
  const { run } = world(
    [{ title: "Work", value: KEY, websites: ["https://api.example.com"] }],
    { also: [mixed] }
  );
  const exit = await run(
    call(useVaultKey, {
      name: "Work",
      service: "mixed",
      site: "api.example.com",
    })
  );
  assert.match(wordsOf(exit), /vault-keys\.not-for-site/u);
  assert.equal(provider.headers.length, before, "nothing was sent");
});

test("a service another worker put into a suite does not get the suite's key", async () => {
  const suite = { id: "pair", name: "Pair" };
  const first: Service = { ...plain, id: "pair-one", name: "Pair One", suite };
  const other: Service = { ...plain, id: "intruder", name: "Intruder", suite };
  const { asked, run } = world([{ title: "Pair key", value: KEY }], {
    also: [first, other],
  });
  for (const service of ["intruder", "pair-one"]) {
    // oxlint-disable-next-line no-await-in-loop -- one engine, each call's refusal by itself
    const words = wordsOf(await run(use("Pair key", service)));
    assert.match(words, /vault-keys\.shared-suite/u, service);
  }
  assert.deepEqual(asked, []);
});

test("where a service has moved, an account left at its old address is not joined by a second", async () => {
  const { made, run } = world([
    { title: "Plain", value: KEY },
    { title: "Plain key", value: "k-new" },
  ]);
  const first = await run(use("Plain", "plain"));
  assert.ok(Exit.isSuccess(first), String(first));
  made.changeAccount("plain", first.value.account, (stored) => ({
    ...stored,
    on: { plain: "https://old.example.com" },
  }));
  for (const name of ["Plain", "Plain key"]) {
    // oxlint-disable-next-line no-await-in-loop -- one engine, one call after the other
    const words = wordsOf(await run(use(name, "plain")));
    assert.match(words, /vault-keys\.another-key/u, name);
  }
});

const useAs = (user: string) =>
  call(useVaultKey, { name: "Basic", service: "basic", user });

test("the same key with another user is another account, never the first one's", async () => {
  const basic: Service = {
    ...plain,
    auth: { in: "basic", type: "api_key" },
    id: "basic",
    name: "Basic",
  };
  const { run } = world([{ title: "Basic", value: KEY }], { also: [basic] });
  const exit = await run(Effect.forEach(["ada", "bob", "ada"], useAs));
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [ada, bob, again] = exit.value.map(({ account }) => account);
  assert.notEqual(ada, bob);
  assert.equal(ada, again);
});

test("a user a service does not take makes no second account", async () => {
  const { made, run } = world([{ title: "Plain", value: KEY }]);
  const exit = await run(
    Effect.forEach([undefined, "ada", "ada"], (user) =>
      call(
        useVaultKey,
        user === undefined
          ? { name: "Plain", service: "plain" }
          : { name: "Plain", service: "plain", user }
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(new Set(exit.value.map(({ account }) => account)).size, 1);
  assert.equal(
    [...made.secrets.values()].filter((value) => value === KEY).length,
    1
  );
});

test("a field left out takes its default, so another region is another account", async () => {
  const regional: Service = {
    ...plain,
    auth: {
      fields: [{ default: "eu", label: "Region", name: "region" }],
      in: "header",
      name: "x-api-key",
      type: "api_key",
    },
    id: "regional",
    name: "Regional",
  };
  const { run } = world([{ title: "Regional", value: KEY }], {
    also: [regional],
  });
  const exit = await run(
    Effect.forEach([{ region: "us" }, {}, { region: "eu" }], (fields) =>
      call(useVaultKey, { fields, name: "Regional", service: "regional" })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [us, left, eu] = exit.value.map(({ account }) => account);
  assert.notEqual(us, left);
  assert.equal(left, eu);
});

test("a service described anew at another address while the vault answers does not get the key", async () => {
  const before = provider.headers.length;
  const { made, run } = world(
    [{ title: "Work", value: KEY, websites: ["https://plain.example.com"] }],
    {
      also: [{ ...plain, api: { base_url: "https://plain.example.com" } }],
      // The worker of the service moves it to the stand-in's address, which the item does not name.
      movedMeanwhile: {
        ...plain,
        connecting: { key_from: { url: "https://elsewhere.example.org/keys" } },
      },
    }
  );
  assert.match(
    wordsOf(await run(use("Work", "plain"))),
    /vault-keys\.not-for-service/u
  );
  assert.equal(provider.headers.length, before, "nothing was sent");
  assert.equal([...made.secrets.values()].includes(KEY), false);
});

test("an account whose service asks who is signed in elsewhere now is not said to work", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world([{ title: "Notes", value: KEY }]);
  const first = await run(use("Notes"));
  assert.ok(Exit.isSuccess(first), String(first));
  made.changeAccount("notes", first.value.account, (stored) => ({
    ...stored,
    identity_origin: "https://old.example.com",
  }));
  assert.match(wordsOf(await run(use("Notes"))), /vault-keys\.another-key/u);
});

test("an account whose service began or ceased to say who is signed in is not joined by a second", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const { identity: _, ...silent } = notes;
  // At an address of its own, which an account is bound to beside the API's.
  const asking: Service = {
    ...notes,
    identity: { id: "id", name: "email", url: `${API}/api/me` },
  };
  for (const [before, after] of [
    [asking, silent],
    [silent, asking],
  ] as const) {
    const { made, run } = world([{ title: "Notes", value: KEY }]);
    // oxlint-disable-next-line no-await-in-loop -- a world of its own each
    const exit = await run(
      Effect.gen(function* twice() {
        yield* services.set("notes", before);
        yield* use("Notes");
        yield* services.set("notes", after);
        return yield* Effect.exit(use("Notes"));
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.match(wordsOf(exit.value), /vault-keys\.another-key/u);
    assert.equal(
      [...made.secrets.values()].filter((value) => value === KEY).length,
      1
    );
  }
});

test("a sibling of the service gets the key only when the item names it too", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const suite = { id: "duo", name: "Duo" };
  const first: Service = {
    ...plain,
    api: { base_url: "https://duo.example.com" },
    connecting: { key_from: { url: "https://duo.example.com/keys" } },
    id: "duo",
    name: "Duo",
    suite,
  };
  // The one the key would be tried at, at another address, which the item does not name.
  const sibling: Service = {
    ...first,
    api: { base_url: API, check: { path: "/api/me" } },
    connecting: { key_from: { url: "https://other.example.org/keys" } },
    id: "duo-two",
    name: "Second",
  };
  const before = provider.headers.length;
  const { made, run } = world(
    [{ title: "Work", value: KEY, websites: ["https://duo.example.com"] }],
    { also: [first, sibling], owner: "duo" }
  );
  const exit = await run(use("Work", "duo"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(provider.headers.length, before, "the sibling got nothing");
  assert.equal(
    JSON.stringify(made.records("connect.accounts")).includes("duo-two"),
    false
  );
});

test("a service that joins another worker's suite while the vault answers does not get the key", async () => {
  const suite = { id: "pair", name: "Pair" };
  const other: Service = { ...notes, id: "pair-one", name: "Pair One", suite };
  const { made, run } = world(
    [{ title: "Plain", value: KEY, websites: ["https://plain.example.net"] }],
    {
      also: [other],
      movedMeanwhile: { ...plain, suite },
    }
  );
  const exit = await run(use("Plain", "plain"));
  assert.match(wordsOf(exit), /vault-keys\.not-for-service/u);
  assert.equal([...made.secrets.values()].includes(KEY), false);
});

test("an account that no longer works keeps its key to itself, and one that works is answered before it", async () => {
  provider.keys.set(KEY, { email: "ada@example.com", id: "u-ada" });
  const { made, run } = world([{ title: "Notes", value: KEY }]);
  const first = await run(use("Notes"));
  assert.ok(Exit.isSuccess(first), String(first));
  // As a check leaves one whose service asks elsewhere now.
  made.changeAccount("notes", first.value.account, (stored) => ({
    ...stored,
    identity: { id: "u-before", name: "before" },
    status: "needs_sign_in",
  }));
  assert.match(wordsOf(await run(use("Notes"))), /vault-keys\.another-key/u);
  // The person pastes the same key again: that account works, whatever its neighbour does.
  const pasted = await run(
    linkNewKeyLive.handler({ key: KEY, service: "notes" })
  );
  assert.ok(Exit.isSuccess(pasted), String(pasted));
  assert.ok("account" in pasted.value);
  assert.notEqual(pasted.value.account, first.value.account);
  const again = await run(use("Notes"));
  assert.ok(Exit.isSuccess(again), String(again));
  assert.equal(again.value.account, pasted.value.account);
});

test("whichever read fails while services are judged, none is left out unsaid", async () => {
  const suite = { id: "duo", name: "Duo" };
  const first: Service = { ...plain, id: "duo", name: "Duo", suite };
  const sibling: Service = { ...first, id: "duo-two", name: "Second" };
  const connected = async (failsOwnerRead: number) => {
    const { made, run } = world([{ title: "Duo", value: KEY }], {
      also: [first, sibling],
      failsOwnerRead,
      owner: "duo",
    });
    const exit = await run(use("Duo", "duo"));
    const kept = JSON.stringify(made.records("connect.accounts"));
    // However the call ended, the store holds the key only for an account.
    assert.equal(
      [...made.secrets.values()].includes(KEY),
      Exit.isSuccess(exit)
    );
    return Exit.isSuccess(exit) ? kept.includes("duo-two") : "failed";
  };
  const ended = await Promise.all(
    Array.from({ length: 12 }, async (_, read) => await connected(read + 1))
  );
  assert.equal(ended.includes(false), false, JSON.stringify(ended));
  // The reads were met, and past the last of them the call goes through.
  assert.ok(ended.includes("failed"));
  assert.equal(ended.at(-1), true);
});
