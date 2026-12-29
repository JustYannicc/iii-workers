// The keys a person put in the vault, over a stand-in Connect server: who may ask, what is listed,
// what is released, and that no name or value reaches a wide event or a trace.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { ConfigProvider, Effect, Layer, Schema, Tracer } from "effect";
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
import { infoOver, WORKERS_INFO } from "./support/engine-workers.ts";

const VAULT = "keysvaultaaaaaaaaaaaaaaaaa";
const TOKEN = "connect-token-canary";
const VALUE = "k-value-canary-0123456789";
const CONNECT = "conn-connect";
/** A call from the connection with that id, which the engine would write into its payload. */
const from = (connection: string) => ({
  metadata: { __test_connection: connection },
});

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

const WORKERS = [
  { id: CONNECT, name: "connect", namespace: "default", pid: 1 },
  { id: "conn-harness", name: "harness", namespace: "default", pid: 1 },
  { id: "conn-far", name: "connect", namespace: "elsewhere", pid: 1 },
];

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: {
    readonly copies?: boolean;
    readonly offered?: boolean;
    readonly token?: string;
    /** Records what the calls and the functions behind them trace. */
    readonly tracer?: Tracer.Tracer;
    readonly vault?: string;
  } = {}
) => {
  const server = await connectServer();
  const events: WideEvent[] = [];
  const layer = serve(listKeysLive, releaseKeyLive).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of({
          copy_keys: options.copies ?? false,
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
            OP_CONNECT_TOKEN: options.token ?? TOKEN,
          },
        })
      )
    )
  );
  const served = effect.pipe(Effect.provide(layer));
  const answer = await Effect.runPromise(
    options.tracer === undefined
      ? served
      : served.pipe(Effect.withTracer(options.tracer))
  );
  return { answer, asked: server.asked, line: JSON.stringify(events) };
};

const list = (caller = CONNECT) => call(listKeys, {}, from(caller));
const release = (id: string, caller = CONNECT) =>
  call(releaseKey, { id }, from(caller));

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

/** An Effect tracer that keeps every span's name and attributes. */
const recording = () => {
  const traced: string[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      traced.push(`span ${options.name} (${options.kind})`);
      const span = new Tracer.NativeSpan(options);
      const set = span.attribute.bind(span);
      span.attribute = (key, value) => {
        traced.push(`${key}=${String(value)}`);
        set(key, value);
      };
      return span;
    },
  });
  return { traced, tracer };
};

test("no trace holds a key, the vault's token or what an item says", async () => {
  const { traced, tracer } = recording();
  const { answer } = await run(list().pipe(Effect.andThen(release("api"))), {
    tracer,
  });
  assert.ok("value" in answer);
  assert.equal(answer.value, VALUE);
  const all = traced.join("\n");
  // The functions' own spans are there; their requests to the server are not traced at all.
  assert.ok(all.includes("span onepassword::keys::release (internal)"), all);
  for (const hidden of [VALUE, TOKEN, "username-canary", "Notes", "Tasks"]) {
    assert.equal(all.includes(hidden), false, hidden);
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

const releaseToCopy = (id: string) =>
  call(releaseKey, { for: "copy", id }, from(CONNECT));

test("a key is released to be copied only while the person turned that on too, and connecting one stays as it was", async () => {
  const off = await run(releaseToCopy("api"));
  assert.equal(codeOf(off.answer), "COPIES_NOT_OFFERED");
  assert.deepEqual(off.asked, []);
  const connecting = await run(release("api"));
  assert.ok("value" in connecting.answer);
  const alone = await run(releaseToCopy("api"), {
    copies: true,
    offered: false,
  });
  assert.equal(codeOf(alone.answer), "KEYS_NOT_OFFERED");
  assert.deepEqual(alone.asked, []);
  const on = await run(releaseToCopy("api"), { copies: true });
  assert.ok("value" in on.answer);
  assert.equal(on.answer.value, VALUE);
});

test("the list says that copying is on only while it is, and by itself without asking 1Password", async () => {
  const on = await run(list(), { copies: true });
  assert.ok("keys" in on.answer);
  assert.equal(on.answer.copies, true);
  assert.equal(on.answer.keys.length, 4);
  const bare = call(listKeys, { without_keys: true }, from(CONNECT));
  const alone = await run(bare, { copies: true });
  assert.deepEqual(alone.answer, { copies: true, keys: [] });
  assert.deepEqual(alone.asked, []);
  const off = await run(bare);
  assert.deepEqual(off.answer, { keys: [] });
  assert.deepEqual(off.asked, []);
  const none = await run(bare, { copies: true, offered: false });
  assert.equal(codeOf(none.answer), "KEYS_NOT_OFFERED");
});

test("settings kept before copying had one of its own read as off", () => {
  const kept = Schema.decodeUnknownSync(settings.schema)({
    logins_vault: "",
    offer_keys: true,
    vault: "Keys",
  });
  assert.equal(kept.offer_keys, true);
  assert.equal(kept.copy_keys, false);
});

test("without a vault, or with a token 1Password refuses, it says which", async () => {
  const unset = await run(list(), { vault: "" });
  assert.equal(codeOf(unset.answer), "VAULT_NOT_SET");
  const refused = await run(list(), { token: "another" });
  assert.equal(codeOf(refused.answer), "BACKEND_AUTH_FAILED");
});
