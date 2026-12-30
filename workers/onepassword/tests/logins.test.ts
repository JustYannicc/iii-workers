// The login provider over a stand-in Connect server: who may ask, what is offered for a page, what
// is released, and that no login reaches a wide event.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createDoor } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { loginsLayer } from "../src/access.ts";
import { callersLayer } from "../src/callers.ts";
import { findLogins, releaseLogin } from "../src/contracts.ts";
import { TAG } from "../src/item.ts";
import { keeperLayer } from "../src/keeper.ts";
import { findLoginsLive, releaseLoginLive } from "../src/logins.ts";
import { settings } from "../src/settings.ts";
import { handingLayer, mayGo } from "../src/told.ts";
import { infoOver, WORKERS_INFO } from "./support/engine-workers.ts";

const VAULT = "loginsvaultaaaaaaaaaaaaaaa";
const TOKEN = "logins-token-canary";
const PASSWORD = "s3cr3t-password-canary";
const SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const SHOP = "https://shop.example.com";
const BROWSER = "conn-browser";
/** A call from the connection with that id, which the engine would write into its payload. */
const from = (connection: string) => ({
  metadata: { __test_connection: connection },
});

interface Stored {
  readonly category?: string;
  readonly fields?: readonly Readonly<Record<string, string>>[];
  readonly id: string;
  readonly state?: string;
  readonly tags?: readonly string[];
  readonly title: string;
  readonly urls?: readonly { readonly href: string }[];
}

const username = (value: string) => ({
  id: "username",
  label: "username",
  purpose: "USERNAME",
  type: "STRING",
  value,
});
const password = {
  id: "password",
  label: "password",
  purpose: "PASSWORD",
  type: "CONCEALED",
  value: PASSWORD,
};
const note = (value: string) => ({
  id: "notesPlain",
  label: "notesPlain",
  purpose: "NOTES",
  type: "STRING",
  value,
});

const at = (href: string) => [{ href }];

const sam: Stored = {
  fields: [
    username("sam@example.com"),
    password,
    { id: "o", label: "one-time password", type: "OTP", value: SEED },
    note("Google, not-a-hint@example.com"),
  ],
  id: "sam",
  title: "Shop",
  urls: at(`${SHOP}/login`),
};

const stored: readonly Stored[] = [
  sam,
  {
    fields: [note("Bought in 2024\nGoogle, sam@example.com\nrecovery 1234")],
    id: "google",
    title: "Shop with Google",
    urls: at(SHOP),
  },
  { ...sam, id: "else", title: "Elsewhere", urls: at("https://example.com") },
  { ...sam, id: "old", state: "ARCHIVED", title: "Archived" },
  { ...sam, category: "PASSWORD", id: "pw", title: "Not a login" },
  { ...sam, id: "kept", tags: [TAG], title: "A secret of iii" },
  {
    fields: [note("nothing to use")],
    id: "empty",
    title: "Empty",
    urls: at(SHOP),
  },
];

/** What Connect lists: everything but the fields. */
const overview = ({ category = "LOGIN", fields: _, ...item }: Stored) => ({
  ...item,
  category,
  vault: { id: VAULT },
});

const connect = async (items: readonly Stored[]) => {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? "");
    const say = (status: number, body: Schema.Json) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const id = request.url?.split("/items/")[1];
    const found = items.find((item) => item.id === id);
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      say(401, {});
    } else if (request.url === "/v1/vaults") {
      say(200, [{ id: VAULT, name: "Logins" }]);
    } else if (id === undefined) {
      say(200, items.map(overview));
    } else if (found === undefined) {
      say(404, {});
    } else {
      say(200, { ...overview(found), fields: found.fields ?? [] });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  });
  const address = server.address();
  assert.ok(address !== null && !Schema.is(Schema.String)(address));
  return { asked, host: `http://127.0.0.1:${address.port}` };
};

const WORKERS = [
  { id: BROWSER, name: "browser", namespace: "default", pid: 1 },
  { id: "conn-other", name: "harness", namespace: "default", pid: 1 },
  { id: "conn-far", name: "browser", namespace: "elsewhere", pid: 1 },
];

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: {
    readonly items?: readonly Stored[];
    /** The keeper's socket. */
    readonly keeper?: string;
    /** What notify does with a notice; without it nothing may ask it. */
    readonly notify?: "never answers" | "refuses" | "sends";
    readonly tell?: string;
    readonly token?: Readonly<Record<string, string>>;
    readonly vault?: string;
  } = {}
) => {
  const server = await connect(options.items ?? stored);
  const events: WideEvent[] = [];
  /** What notify was asked, each payload as it was written. */
  const notices: { readonly functionId: string; readonly said: string }[] = [];
  const notified = (functionId: string, said: string) => {
    notices.push({ functionId, said });
    if (functionId === "notify::withdraw") {
      return Effect.succeed({ status: "withdrawn" });
    }
    if (options.notify === "sends") {
      return Effect.succeed({ chat: "device", message: "m1" });
    }
    return options.notify === "refuses"
      ? Effect.fail(
          new CallFailed({
            code: "NOWHERE",
            functionId,
            message: "nothing was delivered",
          })
        )
      : Effect.never;
  };
  const layer = serve(findLoginsLive, releaseLoginLive).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of({
          copy_keys: false,
          logins_vault: options.vault ?? "Logins",
          offer_keys: false,
          vault: "",
        }),
        loginsLayer(manifest.version),
        callersLayer,
        handingLayer,
        keeperLayer
      )
    ),
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId.startsWith("notify::")) {
            return notified(functionId, JSON.stringify(payload));
          }
          return functionId === WORKERS_INFO
            ? infoOver(WORKERS, payload)
            : proceed;
        },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    ),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: {
            OP_CONNECT_HOST: server.host,
            ...(options.keeper !== undefined && {
              OP_KEEPER_SOCKET: options.keeper,
            }),
            ...(options.tell !== undefined && { OP_LOGINS_TELL: options.tell }),
            ...(options.token ?? { OP_LOGINS_TOKEN: TOKEN }),
          },
        })
      )
    )
  );
  const answer = await Effect.runPromise(effect.pipe(Effect.provide(layer)));
  return {
    answer,
    asked: server.asked,
    line: JSON.stringify(events),
    notices,
  };
};

const find = (origin: string, caller = BROWSER) =>
  call(findLogins, { origin }, from(caller));
const release = (
  id: string,
  parts: readonly ("code" | "password" | "username")[],
  origin = SHOP,
  caller = BROWSER
) => call(releaseLogin, { id, origin, parts }, from(caller));

type Answer = typeof findLogins.output.Type | typeof releaseLogin.output.Type;

const codeOf = (answer: Answer) =>
  "error" in answer ? answer.error.code : JSON.stringify(answer);

test("a page is offered the logins that name its site, without a value, and the note that says Google", async () => {
  const { answer, asked, line } = await run(find(SHOP));
  assert.deepEqual(answer, {
    logins: [
      {
        id: "sam",
        parts: ["username", "password", "code"],
        title: "Shop",
        username: "sam@example.com",
      },
      {
        id: "google",
        parts: [],
        sign_in_with: { account: "sam@example.com", provider: "Google" },
        title: "Shop with Google",
      },
      // No password and no word of another account: still an account of theirs here.
      { id: "empty", parts: [], title: "Empty" },
    ],
  });
  // Only what fits the page was opened.
  assert.deepEqual(
    asked
      .filter((url) => url.includes("/items/"))
      .map((url) => url.split("/").at(-1) ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
    ["empty", "google", "sam"]
  );
  for (const text of [PASSWORD, SEED, TOKEN, "example.com", "Shop"]) {
    assert.equal(line.includes(text), false, text);
  }
});

test.each([
  "https://shop.example.com.example.net",
  "https://other.example.com",
])("nothing is offered or released on %s", async (origin) => {
  const { answer, asked } = await run(find(origin));
  assert.deepEqual(answer, { logins: [] });
  assert.equal(
    asked.some((url) => url.includes("/items/")),
    false
  );
  const refused = await run(release("sam", ["password"], origin));
  assert.equal(codeOf(refused.answer), "LOGIN_NOT_FOR_PAGE");
});

test("a page over plain http is refused before 1Password is asked", async () => {
  const { answer, asked } = await run(
    release("sam", ["password"], "http://shop.example.com")
  );
  assert.equal(codeOf(answer), "PAGE_NOT_SAFE");
  assert.deepEqual(asked, []);
});

test("only what the form asks for is released, and a code is the current one, not its seed", async () => {
  const first = await run(release("sam", ["username"]));
  assert.deepEqual(first.answer, { username: "sam@example.com" });
  const second = await run(release("sam", ["password"]));
  assert.deepEqual(second.answer, { password: PASSWORD });
  assert.equal(second.line.includes(PASSWORD), false);
  const third = await run(release("sam", ["code"]));
  assert.match(JSON.stringify(third.answer), /^\{"code":"\d{6}"\}$/u);
});

test.each(["old", "pw", "kept", "else", "gone"])(
  "%s, which is no website login for the page, is never released",
  async (id) => {
    const { answer } = await run(release(id, ["password"]));
    assert.equal(codeOf(answer), "LOGIN_NOT_FOR_PAGE");
  }
);

test("a part the login does not hold is refused, and a broken seed is not repeated", async () => {
  const none = await run(release("sam", []));
  assert.equal(codeOf(none.answer), "LOGIN_PART_MISSING");
  const hint = await run(release("google", ["password"]));
  assert.equal(codeOf(hint.answer), "LOGIN_PART_MISSING");
  const broken = {
    ...sam,
    fields: [{ id: "o", type: "OTP", value: "no seed!" }],
  };
  const { answer, line } = await run(release("sam", ["code"]), {
    items: [broken],
  });
  assert.equal(codeOf(answer), "LOGIN_PART_MISSING");
  assert.equal(line.includes("no seed!"), false);
});

test.each(["conn-other", "conn-far", "conn-nobody"])(
  "%s is not the browser worker: refused, and 1Password is not asked",
  async (caller) => {
    const found = await run(find(SHOP, caller));
    assert.equal(codeOf(found.answer), "LOGINS_FORBIDDEN");
    assert.deepEqual(found.asked, []);
    const released = await run(release("sam", ["password"], SHOP, caller));
    assert.equal(codeOf(released.answer), "LOGINS_FORBIDDEN");
    assert.deepEqual(released.asked, []);
  }
);

test("with no logins vault, or a token that may not be used, it says so in this vault's words", async () => {
  const unset = await run(find(SHOP), { vault: "" });
  assert.match(JSON.stringify(unset.answer), /VAULT_NOT_SET.*`logins_vault`/u);
  // A token of its own that cannot be read is never replaced by the one for secrets.
  const own = await run(find(SHOP), {
    token: { OP_CONNECT_TOKEN: TOKEN, OP_LOGINS_TOKEN_FILE: "/nowhere/token" },
  });
  assert.match(
    JSON.stringify(own.answer),
    /BACKEND_AUTH_FAILED.*OP_LOGINS_TOKEN/u
  );
  const exposed = await run(find(SHOP), {
    token: { OP_CONNECT_TOKEN_FILE: "/nowhere/token" },
  });
  assert.match(
    JSON.stringify(exposed.answer),
    /BACKEND_AUTH_FAILED.*OP_CONNECT_TOKEN_FILE/u
  );
  const shared = await run(find("https://example.com"), {
    token: { OP_CONNECT_TOKEN: TOKEN },
  });
  assert.match(JSON.stringify(shared.answer), /Elsewhere/u);
});

const TELL = { notify: "sends", tell: "yes" } as const;

test.each([["password"], ["code"], ["username", "password"]] as const)(
  "%s %s goes only once the person was told, with the site and the title and nothing else",
  async (...parts) => {
    const { answer, line, notices } = await run(release("sam", parts), TELL);
    assert.equal("error" in answer, false);
    assert.equal(notices.length, 1);
    const said = notices[0]?.said ?? "";
    assert.match(said, /"title":"iii is signing in at shop\.example\.com"/u);
    // People write accounts into a title: only the details, which no device gets, hold it.
    assert.match(said, /"details":"The login: \u201CShop\u201D"/u);
    assert.equal(said.split("\u201CShop\u201D").length, 2);
    for (const text of ["sam", PASSWORD, SEED, TOKEN, VAULT, "://"]) {
      assert.equal(said.includes(text), false, text);
    }
    assert.equal(line.includes("shop.example.com"), false);
  }
);

test("a list, a username alone and a refused login are not told of", async () => {
  const listed = await run(find(SHOP), TELL);
  const name = await run(release("sam", ["username"]), TELL);
  const none = await run(release("else", ["password"]), TELL);
  assert.deepEqual(
    [listed, name, none].flatMap((ran) => ran.notices),
    []
  );
});

const many = [0, 1, 2, 3, 4, 5, 6].map((number) => ({
  ...sam,
  id: `many${number}`,
  title: `Many ${number}`,
}));
const all = (ids: readonly number[]) =>
  Effect.all(ids.map((id) => release(`many${id}`, ["password"])));

test("after five different logins within an hour the next is held back, and that is told of once", async () => {
  const { answer, notices } = await run(all([0, 1, 2, 3, 4, 4, 0, 5, 6, 1]), {
    items: many,
    ...TELL,
  });
  assert.deepEqual(
    answer.map((one) => ("error" in one ? one.error.code : "given")),
    [
      ...Array.from({ length: 7 }, () => "given"),
      "LOGINS_HELD_BACK",
      "LOGINS_HELD_BACK",
      "given",
    ]
  );
  const held = notices.filter(({ said }) => said.includes("held back a login"));
  assert.equal(held.length, 1);
  assert.match(
    held[0]?.said ?? "",
    /"details":"The login: \u201CMany 5\u201D"/u
  );
  assert.equal(notices.length, 9);
});

test("they are held back where nobody is told, too", async () => {
  const { answer, notices } = await run(all([0, 1, 2, 3, 4, 5]), {
    items: many,
  });
  assert.equal(codeOf(answer.at(-1) ?? {}), "LOGINS_HELD_BACK");
  assert.deepEqual(notices, []);
});

test("an hour later the next one goes", async () => {
  const page = new URL(SHOP);
  const goes = (id: string) =>
    mayGo(id, "Shop", page).pipe(
      Effect.as("given"),
      Effect.catchTag("Refused", ({ problem }) => Effect.succeed(problem))
    );
  const { answer } = await run(
    Effect.gen(function* laterOn() {
      const first = yield* Effect.all(["a", "b", "c", "d", "e"].map(goes));
      const held = yield* goes("f");
      yield* TestClock.adjust("59 minutes");
      const still = yield* goes("f");
      yield* TestClock.adjust("1 minute");
      return [...first, held, still, yield* goes("f")];
    }).pipe(Effect.provide([handingLayer, TestClock.layer()]))
  );
  assert.deepEqual(answer, [
    ...Array.from({ length: 5 }, () => "given"),
    "logins_held_back",
    "logins_held_back",
    "given",
  ]);
});

test("one that was not used for want of a notice does not count", async () => {
  const { answer } = await run(all([0, 1, 2, 3, 4, 5]), {
    items: many,
    notify: "refuses",
    tell: "yes",
  });
  assert.deepEqual(
    answer.map(codeOf),
    Array.from({ length: 6 }, () => "LOGIN_NOT_TOLD")
  );
});

test("each release is told of by itself", async () => {
  const twice = Effect.andThen(
    release("sam", ["password"]),
    release("sam", ["password"])
  );
  const { notices } = await run(twice, TELL);
  const ids = notices.map(
    ({ said }) => /"deliveryId":"(?<id>[^"]+)"/u.exec(said)?.groups?.id
  );
  assert.equal(new Set(ids).size, 2);
});

test.each(["refuses", "never answers"] as const)(
  "when notify %s, the login is not used and the notice is taken back",
  async (notify) => {
    const { answer, line, notices } = await run(release("sam", ["password"]), {
      notify,
      tell: "yes",
    });
    assert.equal(codeOf(answer), "LOGIN_NOT_TOLD");
    assert.equal(JSON.stringify(answer).includes(PASSWORD), false);
    assert.equal(line.includes(PASSWORD), false);
    assert.deepEqual(
      notices.map(({ functionId }) => functionId),
      ["notify::send", "notify::withdraw"]
    );
  }
);

test.each([undefined, "", "no", " No "])(
  "with OP_LOGINS_TELL %s nobody is told",
  async (tell) => {
    const { answer, notices } = await run(release("sam", ["password"]), {
      ...(tell !== undefined && { tell }),
    });
    assert.deepEqual(answer, { password: PASSWORD });
    assert.deepEqual(notices, []);
  }
);

test("a slip in OP_LOGINS_TELL tells", async () => {
  const { answer } = await run(release("sam", ["password"]), {
    notify: "refuses",
    tell: "ys",
  });
  assert.equal(codeOf(answer), "LOGIN_NOT_TOLD");
});

test("a login saved with or without www. is offered and released on the other", async () => {
  const plain = { ...sam, id: "plain", urls: at("https://example.com/login") };
  const items = [plain];
  const www = "https://www.example.com";
  const found = await run(find(www), { items });
  assert.match(JSON.stringify(found.answer), /"id":"plain"/u);
  const given = await run(release("plain", ["password"], www), {
    items,
    ...TELL,
  });
  assert.deepEqual(given.answer, { password: PASSWORD });
  assert.match(given.notices[0]?.said ?? "", /signing in at example\.com"/u);
  const other = await run(find("https://login.example.com"), { items });
  assert.deepEqual(other.answer, { logins: [] });
});

/** A keeper that says these lines, and what it was asked. */
const keeperOf = async (answers: Readonly<Record<string, string>>) => {
  const folder = mkdtempSync(path.join(tmpdir(), "keeper-"));
  const asked: string[] = [];
  const door = createDoor({ allowHalfOpen: true }, (way) => {
    way.setEncoding("utf-8");
    way.on("error", () => {
      way.destroy();
    });
    way.on("data", (said) => {
      const line = String(said).trim();
      asked.push(line);
      const { ask } = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ ask: Schema.String }))
      )(line);
      way.end(answers[ask] ?? "");
    });
  });
  const socket = path.join(folder, "ask.sock");
  door.listen(socket);
  await once(door, "listening");
  onTestFinished(() => {
    door.close();
    rmSync(folder, { force: true, recursive: true });
  });
  return { asked, socket };
};
const failing = (code: string) => `${JSON.stringify({ error: { code } })}\n`;
const having = (more: Readonly<Record<string, Schema.Json>>) =>
  `${JSON.stringify({ elsewhere: [], held: [], logins: [], ...more })}\n`;
const kept = {
  id: "k1",
  parts: ["username", "password"],
  title: "Kept",
  username: "sam@example.com",
  vault: "Personal",
};

test("a keeper with a key answers in place of the vault, which is not asked", async () => {
  const { asked: questions, socket } = await keeperOf({
    find: having({ logins: [kept] }),
    release: `${JSON.stringify({ password: PASSWORD })}\n`,
  });
  const { answer, asked, line } = await run(
    Effect.all([find(SHOP), release("k1", ["password"])]),
    { keeper: socket, token: {} }
  );
  const { vault: _, ...offered } = kept;
  assert.deepEqual(answer, [{ logins: [offered] }, { password: PASSWORD }]);
  assert.deepEqual(asked, []);
  assert.deepEqual(questions, [
    `{"ask":"find","origin":"${SHOP}"}`,
    `{"ask":"release","id":"k1","origin":"${SHOP}","parts":["password"]}`,
  ]);
  for (const own of [PASSWORD, "sam@example.com", "Kept", "shop"]) {
    assert.ok(!line.includes(own), own);
  }
});

test("without a keeper, or with one that has no key, the logins are read as before", async () => {
  const { socket } = await keeperOf({
    find: failing("NO_KEY"),
    release: failing("NO_KEY"),
  });
  const both = Effect.all([
    find(SHOP),
    release("sam", ["password"]),
    release("else", ["password"]),
  ]);
  const { answer: before, asked: askedBefore } = await run(both);
  assert.ok("logins" in before[0] && before[0].logins.length === 3);
  assert.deepEqual(before[1], { password: PASSWORD });
  for (const keeper of ["", "/nowhere/ask.sock", socket]) {
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other
    const { answer, asked } = await run(both, { keeper });
    assert.deepEqual(answer, before, keeper);
    assert.deepEqual(asked.toSorted(), askedBefore.toSorted(), keeper);
  }
});

test("a keeper that is there and fails is never a reason to look elsewhere", async () => {
  for (const [said, code] of [
    [failing("HELD_BACK"), "LOGIN_HELD_BACK"],
    [failing("CODE_BEFORE_PASSWORD"), "CODE_BEFORE_PASSWORD"],
    [failing("TOO_MANY_ADDRESSES"), "LOGINS_HELD_BACK"],
    [failing("SOMETHING_NEW"), "KEEPER_AWAY"],
    ["not json\n", "KEEPER_AWAY"],
    ["", "KEEPER_AWAY"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other
    const { socket } = await keeperOf({ find: said, release: said });
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other
    const { answer, asked } = await run(
      Effect.all([find(SHOP), release("sam", ["password"])]),
      { keeper: socket }
    );
    assert.deepEqual(
      answer.map((one) => codeOf(one)),
      [code, code]
    );
    assert.deepEqual(asked, []);
  }
});

test("with nothing to pick the person hears why, and two vaults are told apart", async () => {
  for (const [said, wanted] of [
    [having({ held: [{ title: "Hub", why: "big" }] }), "LOGIN_HELD_BACK"],
    [having({ elsewhere: ["Shop"] }), "LOGIN_FOR_OTHER_ADDRESS"],
    [having({}), JSON.stringify({ logins: [] })],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other
    const { socket } = await keeperOf({ find: said });
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other
    const { answer } = await run(find(SHOP), { keeper: socket });
    assert.equal(codeOf(answer), wanted);
    assert.ok(!JSON.stringify(answer).includes("Hub"));
  }
  const { socket } = await keeperOf({
    find: having({ logins: [kept, { ...kept, id: "k2", vault: "Work" }] }),
  });
  const { answer } = await run(find(SHOP), { keeper: socket });
  assert.ok("logins" in answer);
  assert.deepEqual(
    answer.logins.map(({ title }) => title),
    ["Kept (Personal)", "Kept (Work)"]
  );
});

const sentenceOf = (answer: Answer) =>
  "error" in answer ? answer.error.message : "";

test("the keeper's own sentence reaches the person, and one too long is none of its answers", async () => {
  const words = "Held back. Do this or that.";
  const { socket } = await keeperOf({
    find: having({ held: [{ title: "Hub", why: "big" }], message: words }),
    release: `${JSON.stringify({ error: { code: "HELD_BACK", message: words } })}\n`,
  });
  const { answer, line } = await run(
    Effect.all([find(SHOP), release("k1", ["password"])]),
    { keeper: socket }
  );
  assert.deepEqual(
    answer.map((one) => [codeOf(one), sentenceOf(one)]),
    [
      ["LOGIN_HELD_BACK", words],
      ["LOGIN_HELD_BACK", words],
    ]
  );
  assert.ok(!line.includes(words));
  const long = await keeperOf({ find: having({ message: "x".repeat(401) }) });
  const { answer: none } = await run(find(SHOP), { keeper: long.socket });
  assert.equal(codeOf(none), "KEEPER_AWAY");
});

test("the keeper is only asked for the browser", async () => {
  const { asked, socket } = await keeperOf({ find: having({}) });
  const { answer } = await run(find(SHOP, "conn-other"), { keeper: socket });
  assert.equal(codeOf(answer), "LOGINS_FORBIDDEN");
  assert.deepEqual(asked, []);
});
