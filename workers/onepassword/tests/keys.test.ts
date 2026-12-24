// The keys a person put in the vault, over a stand-in Connect server: who may ask, what is listed,
// what is released, and that no name or value reaches a wide event.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { ConfigProvider, Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { layer as onePassword } from "../src/access.ts";
import { callersLayer } from "../src/callers.ts";
import { listKeys, releaseKey } from "../src/contracts.ts";
import { TAG } from "../src/item.ts";
import { listKeysLive, releaseKeyLive } from "../src/keys.ts";
import { settings } from "../src/settings.ts";

const VAULT = "keysvaultaaaaaaaaaaaaaaaaa";
const TOKEN = "connect-token-canary";
const VALUE = "k-value-canary-0123456789";
const CONNECT = "conn-connect";

interface Stored {
  readonly category: string;
  readonly fields?: readonly Readonly<Record<string, string>>[];
  readonly id: string;
  readonly state?: string;
  readonly tags?: readonly string[];
  readonly title: string;
  readonly urls?: readonly { readonly href: string }[];
}

const credential = { id: "credential", type: "CONCEALED", value: VALUE };
const password = { id: "password", type: "CONCEALED", value: VALUE };

const stored: readonly Stored[] = [
  {
    category: "API_CREDENTIAL",
    fields: [
      { id: "username", type: "STRING", value: "username-canary" },
      credential,
      { id: "hostname", type: "STRING", value: "api.notes.example.com" },
    ],
    id: "api",
    title: "Notes API",
  },
  {
    category: "PASSWORD",
    fields: [password],
    id: "pw",
    title: "Tasks token",
    urls: [{ href: "https://tasks.example.com" }],
  },
  { category: "API_CREDENTIAL", id: "empty", title: "Empty" },
  {
    category: "API_CREDENTIAL",
    fields: [
      credential,
      { id: "hostname", type: "STRING", value: "production" },
    ],
    id: "env",
    title: "Notes in production",
  },
  { category: "LOGIN", fields: [password], id: "login", title: "Shop" },
  { category: "SECURE_NOTE", id: "note", title: "Recovery codes" },
  {
    category: "PASSWORD",
    fields: [password],
    id: "kept",
    tags: [TAG],
    title: "CONNECT_SIGN_IN",
  },
  {
    category: "PASSWORD",
    fields: [password],
    id: "old",
    state: "ARCHIVED",
    title: "Archived",
  },
];

/** What Connect lists: everything but the fields. */
const overview = ({ fields: _, ...item }: Stored) => ({
  ...item,
  vault: { id: VAULT },
});

const connectServer = async () => {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? "");
    const say = (status: number, body: Schema.Json) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const id = request.url?.split("/items/")[1];
    const found = stored.find((item) => item.id === id);
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      say(401, {});
    } else if (request.url === "/v1/vaults") {
      say(200, [{ id: VAULT, name: "Keys" }]);
    } else if (id === undefined) {
      say(200, stored.map(overview));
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

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: {
    readonly offered?: boolean;
    readonly token?: string;
    readonly vault?: string;
  } = {}
) => {
  const server = await connectServer();
  const events: WideEvent[] = [];
  const layer = serve(listKeysLive, releaseKeyLive).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of({
          logins_vault: "",
          offer_keys: options.offered ?? true,
          vault: options.vault ?? "Keys",
        }),
        onePassword(manifest.version),
        callersLayer
      )
    ),
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId }, proceed) =>
          functionId === "engine::workers::list"
            ? Effect.succeed({
                workers: [
                  { id: CONNECT, name: "connect", namespace: "default" },
                  { id: "conn-harness", name: "harness", namespace: "default" },
                  { id: "conn-far", name: "connect", namespace: "elsewhere" },
                ],
              })
            : proceed,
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
            OP_CONNECT_TOKEN: options.token ?? TOKEN,
          },
        })
      )
    )
  );
  const answer = await Effect.runPromise(effect.pipe(Effect.provide(layer)));
  return { answer, asked: server.asked, line: JSON.stringify(events) };
};

const list = (caller = CONNECT) =>
  call(listKeys, { _caller_worker_id: caller });
const release = (id: string, caller = CONNECT) =>
  call(releaseKey, { _caller_worker_id: caller, id });

type Answer = typeof listKeys.output.Type | typeof releaseKey.output.Type;
const codeOf = (answer: Answer) =>
  "error" in answer ? answer.error.code : JSON.stringify(answer);

test("the keys a person put in the vault are listed by name, without opening one", async () => {
  const { answer, asked, line } = await run(list());
  assert.deepEqual(answer, {
    keys: [
      { id: "api", title: "Notes API", websites: [] },
      {
        id: "pw",
        title: "Tasks token",
        websites: ["https://tasks.example.com"],
      },
      { id: "empty", title: "Empty", websites: [] },
      { id: "env", title: "Notes in production", websites: [] },
    ],
  });
  assert.equal(
    asked.some((path) => path.includes("/items/")),
    false
  );
  for (const text of ["Notes", "Tasks", "example.com", TOKEN]) {
    assert.equal(line.includes(text), false, text);
  }
});

test("a released key comes with what the item says of itself, and its other fields are left out", async () => {
  const api = await run(release("api"));
  assert.deepEqual(api.answer, {
    title: "Notes API",
    value: VALUE,
    websites: ["api.notes.example.com"],
  });
  assert.equal(api.line.includes(VALUE), false);
  assert.equal(api.line.includes("Notes"), false);
  const env = await run(release("env"));
  assert.deepEqual(env.answer, {
    title: "Notes in production",
    value: VALUE,
    websites: [],
  });
  const pw = await run(release("pw"));
  assert.deepEqual(pw.answer, {
    title: "Tasks token",
    value: VALUE,
    websites: ["https://tasks.example.com"],
  });
});

test.each(["login", "note", "kept", "old", "gone"])(
  "%s, which is no key a person put there, is never released",
  async (id) => {
    const { answer, line } = await run(release(id));
    assert.equal(codeOf(answer), "KEY_NOT_FOUND");
    assert.equal(line.includes(VALUE), false);
  }
);

test("an item without a key says so", async () => {
  const { answer } = await run(release("empty"));
  assert.equal(codeOf(answer), "VALUE_MISSING");
});

test.each(["conn-harness", "conn-far", "conn-nobody"])(
  "%s is not the connect worker: refused, and 1Password is not asked",
  async (caller) => {
    const listed = await run(list(caller));
    assert.equal(codeOf(listed.answer), "KEYS_FORBIDDEN");
    assert.deepEqual(listed.asked, []);
    const released = await run(release("api", caller));
    assert.equal(codeOf(released.answer), "KEYS_FORBIDDEN");
    assert.deepEqual(released.asked, []);
  }
);

test("while the person has not turned it on, nothing is listed or released", async () => {
  const listed = await run(list(), { offered: false });
  const released = await run(release("api"), { offered: false });
  assert.equal(codeOf(listed.answer), "KEYS_NOT_OFFERED");
  assert.equal(codeOf(released.answer), "KEYS_NOT_OFFERED");
  assert.deepEqual([...listed.asked, ...released.asked], []);
});

test("without a vault, or with a token 1Password refuses, it says which", async () => {
  const unset = await run(list(), { vault: "" });
  assert.equal(codeOf(unset.answer), "VAULT_NOT_SET");
  const refused = await run(list(), { token: "another" });
  assert.equal(codeOf(refused.answer), "BACKEND_AUTH_FAILED");
});
