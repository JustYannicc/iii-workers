// Proof of simplelogin on a scratch engine (III_URL, from `pnpm engine`), against a stand-in for
// connect and SimpleLogin: this script registers as `connect` and answers from aliases in memory,
// newest first, with real times, on paths filled in as connect fills them. Never point it at an
// engine where the real connect runs; it refuses to start there. It runs the real simplelogin
// worker and a subscriber that knows only the event's id, and checks: an alias made, listed and
// turned off through the worker's functions; a first look raises nothing; one alias made raises
// one event, and the next look none. It can be run again on the same engine.
//
//   pnpm engine && node workers/simplelogin/live/alias-events.ts
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine (pnpm engine).");
}
const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) {
    failures.push(what);
  }
};

// SimpleLogin, in memory: aliases with their creation time.
interface StandInAlias {
  readonly id: number;
  readonly created: number;
  enabled: boolean;
}
const aliases: StandInAlias[] = [];
// Ids above any an earlier run made, so a run again on the same engine meets no old alias.
let nextId = Date.now() % 1_000_000_000;
const now = () => Math.floor(Date.now() / 1000);
const serialize = (alias: StandInAlias) => ({
  creation_timestamp: alias.created,
  disable_pgp: false,
  email: `alias${alias.id}@example.net`,
  enabled: alias.enabled,
  id: alias.id,
  latest_activity: null,
  mailboxes: [{ email: "me@example.com", id: 1 }],
  name: null,
  nb_block: 0,
  nb_forward: 0,
  nb_reply: 0,
  note: null,
  pinned: false,
  support_pgp: false,
});

const ALIAS = /^\/api\/aliases\/(?<id>\d+)(?<rest>\/toggle)?$/u;

const answer = (sent: Sent): Answer => {
  const at = ALIAS.exec(sent.path)?.groups;
  const known = aliases.find(({ id }) => String(id) === at?.id);
  if (sent.method === "POST" && sent.path === "/api/alias/random/new") {
    nextId += 1;
    const made = { created: now(), enabled: true, id: nextId };
    aliases.push(made);
    return { body: serialize(made), status: 201 };
  }
  if (sent.method === "GET" && sent.path === "/api/v2/aliases") {
    const ordered = aliases.toSorted((a, b) => b.created - a.created);
    return { body: { aliases: ordered.map(serialize) }, status: 200 };
  }
  if (known !== undefined && sent.method === "GET" && at?.rest === undefined) {
    return { body: serialize(known), status: 200 };
  }
  if (known !== undefined && sent.method === "POST" && at?.rest === "/toggle") {
    known.enabled = !known.enabled;
    return { body: { enabled: known.enabled }, status: 200 };
  }
  if (sent.method === "GET" && sent.path === "/api/notifications") {
    return { body: { more: false, notifications: [] }, status: 200 };
  }
  return {
    body: { error: `not in the stand-in: ${sent.method} ${sent.path}` },
    status: 404,
  };
};

const iii = registerWorker(url, { workerName: "connect" });
const functionsListed = async () =>
  JSON.stringify(
    await iii.call({ function_id: "engine::functions::list", payload: {} })
  );
// Never stand in where a real connect serves: its accounts would be shadowed.
const before = await functionsListed();
if (before.includes('"connect::request"')) {
  await iii.shutdown();
  throw new Error(
    "connect::request is already served on this engine: run this on a scratch engine."
  );
}
// oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
iii.registerFunction("connect::services::register", async () => ({}), {
  description: "Stand-in: accepts any service.",
});
iii.registerFunction(
  "connect::accounts::get",
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (input: { account?: string; service: string }) => ({
    account: input.account ?? "work",
    connected_at: "2026-01-01T00:00:00.000Z",
    default: input.account === undefined,
    identity: { id: "1", name: "someone@example.com" },
    labels: [],
    scopes: [],
    service: input.service,
    services: [input.service],
    sign_in_url: `http://127.0.0.1/connect/start?service=${input.service}`,
    status: "connected",
  }),
  { description: "Stand-in: one connected account, work." }
);
iii.registerFunction(
  "connect::request",
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (input: Parameters<typeof asSent>[0]) => {
    // Filled in as connect fills it; a template connect would refuse throws here.
    const sent = asSent(input);
    const { body, status } = answer(sent);
    console.log(`simplelogin asked ${sent.method} ${sent.path}: ${status}`);
    return {
      account: sent.account ?? "work",
      body,
      content_type: "application/json",
      headers: {},
      labels: [],
      status,
    };
  },
  { description: "Stand-in: SimpleLogin's API over aliases in memory." }
);

/** Waits a second at a time, up to `seconds`, until `done` says so. */
const until = async (
  done: () => Promise<boolean> | boolean,
  seconds: number
): Promise<boolean> => {
  if (await done()) {
    return true;
  }
  if (seconds <= 0) {
    return false;
  }
  await sleep(1000);
  return await until(done, seconds - 1);
};

const Made = Schema.Struct({ enabled: Schema.Boolean, id: Schema.Int });
const Listed = Schema.Struct({ aliases: Schema.Array(Made) });
const Look = Schema.Struct({
  codes: Schema.optionalKey(Schema.Array(Schema.String)),
  emitted: Schema.Int,
  skipped: Schema.optionalKey(Schema.String),
});
const Raised = Schema.Struct({ alias_id: Schema.Int, event_id: Schema.String });
type Payload = Readonly<Record<string, number | boolean | string>>;
const call = async <A>(
  schema: Schema.Codec<A, unknown>,
  id: string,
  payload: Payload
) =>
  await iii
    .call({ function_id: id, payload })
    .then((answered) => Schema.decodeUnknownSync(schema)(answered));

// The ids this proof calls; it starts once all are there.
const CALLED = [
  "simplelogin::aliases::create-random",
  "simplelogin::aliases::list",
  "simplelogin::aliases::set-enabled",
  "simplelogin::on-alias-created",
];
const POLL = "simplelogin::on-alias-created::poll";

/** A look by hand; one the worker's own clock was running is asked again. */
const look = async (tries = 5): Promise<typeof Look.Type> => {
  const result = await call(Look, POLL, {});
  console.log(`look: ${JSON.stringify(result)}`);
  const busy =
    result.skipped === "already polling" ||
    result.skipped === "another copy is looking";
  if (!busy || tries <= 0) {
    return result;
  }
  await sleep(1000);
  return await look(tries - 1);
};

const events: (typeof Raised.Type)[] = [];
const worker = spawn(process.execPath, ["src/index.ts"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  env: { ...process.env, III_URL: url },
  stdio: ["ignore", "ignore", "inherit"],
});
const listener = registerWorker(url, { workerName: "listener" });
try {
  const registered = await until(async () => {
    const listed = await functionsListed();
    return CALLED.every((id) => listed.includes(`"${id}"`));
  }, 30);
  if (!registered) {
    throw new Error("the simplelogin worker did not register");
  }
  // A cursor an earlier run left: this run starts from nothing.
  await iii.call({ function_id: `${POLL}::reset`, payload: {} });

  // The functions: an alias made, listed, turned off.
  const first = await call(Made, "simplelogin::aliases::create-random", {});
  const listed = await call(Listed, "simplelogin::aliases::list", {});
  expect(
    listed.aliases.some(({ id }) => id === first.id),
    `an alias is made (${first.id}) and listed`
  );
  const off = await call(
    Schema.Struct({ enabled: Schema.Boolean }),
    "simplelogin::aliases::set-enabled",
    { enabled: false, id: first.id }
  );
  const after = await call(Listed, "simplelogin::aliases::list", {});
  expect(
    !off.enabled &&
      after.aliases.find(({ id }) => id === first.id)?.enabled === false,
    "the alias is turned off"
  );

  // A subscriber that knows only the event's id.
  listener.registerFunction(
    "listener::got",
    // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
    async (delivery: { input?: unknown }) => {
      console.log(`subscriber got ${JSON.stringify(delivery.input)}`);
      events.push(Schema.decodeUnknownSync(Raised)(delivery.input));
      return null;
    },
    { description: "Records each alias event it receives." }
  );
  await listener
    .observe(
      { capture: ["input"], function_id: "simplelogin::on-alias-created" },
      "listener::got"
    )
    .ready();

  // The first look marks where now is and raises nothing for the alias already there.
  const start = await look();
  expect(
    start.emitted === 0 && start.codes?.includes("starting_point") === true,
    "a first look raises nothing and says starting_point"
  );

  // One alias made, in a later second (SimpleLogin's times are whole seconds).
  await sleep(1100);
  const second = await call(Made, "simplelogin::aliases::create-random", {});
  const raised = await look();
  const arrived = await until(() => events.length > 0, 10);
  const next = await look();
  expect(
    // The worker's own clock may have raised it a moment before this look did.
    raised.emitted <= 1 &&
      arrived &&
      events.length === 1 &&
      events[0]?.alias_id === second.id,
    `one alias made (${second.id}) raises one event (got ${events.length})`
  );
  expect(next.emitted === 0, "the next look raises none");
} finally {
  worker.kill("SIGTERM");
  await listener.shutdown();
  await iii.shutdown();
}
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("PASSED");
process.exit(0);
