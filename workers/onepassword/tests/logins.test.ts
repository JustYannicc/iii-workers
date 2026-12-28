// The login provider over a stand-in Connect server: who may ask, what is offered for a page, what
// is released, and that no login reaches a wide event.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { ConfigProvider, Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { loginsLayer } from "../src/access.ts";
import { callersLayer } from "../src/callers.ts";
import { findLogins, releaseLogin } from "../src/contracts.ts";
import { TAG } from "../src/item.ts";
import { findLoginsLive, releaseLoginLive } from "../src/logins.ts";
import { settings } from "../src/settings.ts";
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
    readonly token?: Readonly<Record<string, string>>;
    readonly vault?: string;
  } = {}
) => {
  const server = await connect(options.items ?? stored);
  const events: WideEvent[] = [];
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
        callersLayer
      )
    ),
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId, payload }, proceed) =>
          functionId === WORKERS_INFO ? infoOver(WORKERS, payload) : proceed,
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
            ...(options.token ?? { OP_LOGINS_TOKEN: TOKEN }),
          },
        })
      )
    )
  );
  const answer = await Effect.runPromise(effect.pipe(Effect.provide(layer)));
  return { answer, asked: server.asked, line: JSON.stringify(events) };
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
      .filter((path) => path.includes("/items/"))
      .map((path) => path.split("/").at(-1) ?? "")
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
    asked.some((path) => path.includes("/items/")),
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
