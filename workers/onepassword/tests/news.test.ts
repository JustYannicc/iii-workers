// What the person hears of the keeper: over a made-up one on a real socket, with a clock of the test's.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { loginNews } from "../src/contracts.ts";
import { findAtKeeper, keeperLayer, releaseAtKeeper } from "../src/keeper.ts";
import type { Keeper } from "../src/keeper.ts";
import { newsLayer, newsLive } from "../src/news.ts";

const START = 1_800_000_000_000;
const MINUTE = 60_000;
const SHOP = "https://shop.example.com";

interface Line {
  readonly at: number;
  readonly host: string;
  readonly title: string;
}
interface Says {
  away?: number;
  foreign_key_at?: number;
  held?: readonly { readonly title: string; readonly why: string }[];
  lines?: readonly Line[];
  others?: readonly { readonly category: string; readonly title: string }[];
  /** What it answers instead, to everything. */
  instead?: string;
}

const Asked = Schema.fromJsonString(Schema.Struct({ ask: Schema.String }));

/** A keeper that says what `says` holds at that moment, and what it was asked. */
const keeperOf = async (says: Says) => {
  const folder = mkdtempSync(path.join(tmpdir(), "keeper-news-"));
  const asked: string[] = [];
  const door = createServer({ allowHalfOpen: true }, (way) => {
    way.setEncoding("utf-8");
    way.on("error", () => {
      way.destroy();
    });
    way.on("data", (said) => {
      const { ask } = Schema.decodeUnknownSync(Asked)(String(said));
      asked.push(ask);
      const { others = [], instead, ...more } = says;
      const status = {
        away: 0,
        held: [],
        lines: [],
        ...more,
        vaults: [{ others, title: "Personal logins" }],
      };
      const answers = new Map<string, object>([
        ["find", { elsewhere: [], held: [], logins: [] }],
        ["release", { password: "made-up" }],
        ["status", status],
      ]);
      way.end(instead ?? `${JSON.stringify(answers.get(ask))}\n`);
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

const Notice = Schema.Struct({
  body: Schema.optionalKey(Schema.String),
  deliveryId: Schema.String,
  details: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
});

interface Heard {
  readonly functionId: string;
  readonly notice: typeof Notice.Type;
}

/** Runs `story` in one worker, whose clock stands at START until the story moves it. */
const during = async <A, E>(
  socket: string,
  notify: { works: boolean },
  story: Effect.Effect<A, E, IIIWorker | Keeper>
) => {
  const heard: Heard[] = [];
  const events: WideEvent[] = [];
  const layer = serve(newsLive).pipe(
    Layer.provide(newsLayer),
    Layer.provideMerge(keeperLayer),
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId, payload }, proceed) => {
          if (!functionId.startsWith("notify::")) {
            return proceed;
          }
          const notice = Schema.decodeUnknownSync(Notice)(payload);
          if (!notify.works) {
            return Effect.fail(
              new CallFailed({ code: "AWAY", functionId, message: "away" })
            );
          }
          heard.push({ functionId, notice });
          return Effect.succeed({ status: "withdrawn" });
        },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    ),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({ env: { OP_KEEPER_SOCKET: socket } })
      )
    )
  );
  await Effect.runPromise(
    TestClock.setTime(START).pipe(
      Effect.andThen(story.pipe(Effect.provide(layer))),
      Effect.provide(TestClock.layer())
    )
  );
  return { heard, line: JSON.stringify(events) };
};

const round = call(loginNews, {});
const pass = (minutes: number) => TestClock.adjust(minutes * MINUTE);
/** A round a minute, as the cron runs them. */
const rounds = (minutes: number) =>
  pass(1).pipe(Effect.andThen(round), Effect.repeat({ times: minutes - 1 }));
const works = () => ({ works: true });

test("a login the person picked is not told of, and one that went to somebody else is, once", async () => {
  const says: Says = {};
  const { socket } = await keeperOf(says);
  const mine = { at: START, host: "shop.example.com", title: "Shop" };
  const other = { at: START + MINUTE, host: "bank.example.org", title: "Bank" };
  const { heard, line } = await during(
    socket,
    works(),
    Effect.gen(function* story() {
      yield* releaseAtKeeper({ id: "k1", origin: SHOP, parts: ["password"] });
      says.lines = [mine];
      yield* round;
      yield* pass(2);
      says.lines = [mine, other];
      yield* round;
      yield* round;
    })
  );
  assert.equal(heard.length, 1);
  const [one] = heard;
  assert.match(one?.notice.body ?? "", /^For bank\.example\.org\./u);
  assert.equal(one?.notice.details, "\u201CBank\u201D for bank.example.org");
  for (const text of ["Bank", "bank.example.org", "Shop", "made-up"]) {
    assert.equal(line.includes(text), false, text);
  }
});

test.each([
  { at: START + 5 * MINUTE, host: "shop.example.com", title: "Shop" },
  { at: START, host: "www.shop.example.com", title: "Shop" },
])(
  "$host at $at is somebody else's: another time, or another site",
  async (line) => {
    const { socket } = await keeperOf({ lines: [line] });
    const { heard } = await during(
      socket,
      works(),
      releaseAtKeeper({ id: "k1", origin: SHOP, parts: ["password"] }).pipe(
        Effect.andThen(pass(6)),
        Effect.andThen(round)
      )
    );
    assert.equal(heard.length, 1);
  }
);

test("an answer that came too late may still have been given, and lines from before the start are left", async () => {
  const says: Says = { instead: "" };
  const { socket } = await keeperOf(says);
  const { heard } = await during(
    socket,
    works(),
    Effect.gen(function* story() {
      yield* releaseAtKeeper({
        id: "k1",
        origin: SHOP,
        parts: ["password"],
      }).pipe(Effect.ignore);
      delete says.instead;
      says.lines = [
        { at: START - 1, host: "old.example.com", title: "Old" },
        { at: START + MINUTE, host: "shop.example.com", title: "Shop" },
      ];
      yield* pass(2);
      yield* round;
    })
  );
  assert.deepEqual(heard, []);
});

test("what notify didn't take is said again under the same id, until it did", async () => {
  const says: Says = {
    lines: [{ at: START, host: "bank.example.org", title: "Bank" }],
  };
  const { socket } = await keeperOf(says);
  const notify = { works: false };
  const { heard } = await during(
    socket,
    notify,
    Effect.gen(function* story() {
      assert.equal((yield* round).said, 0);
      notify.works = true;
      assert.equal((yield* round).said, 1);
      assert.equal((yield* round).said, 0);
    })
  );
  assert.equal(heard.length, 1);
});

test("something that is no login is told of, taken back when it's out, and told of again when it's back", async () => {
  const root = [{ category: "SshKey", title: "root key" }];
  const says: Says = { others: root };
  const { socket } = await keeperOf(says);
  const { heard } = await during(
    socket,
    works(),
    Effect.gen(function* story() {
      yield* rounds(3);
      says.others = [];
      yield* rounds(2);
      says.others = root;
      yield* rounds(2);
    })
  );
  assert.deepEqual(
    heard.map(({ functionId }) => functionId),
    ["notify::send", "notify::withdraw", "notify::send"]
  );
  assert.equal(heard[0]?.notice.details, "\u201Croot key\u201D (SshKey)");
  assert.equal(heard[0]?.notice.deliveryId, heard[1]?.notice.deliveryId);
  // notify never tells twice under one id.
  assert.notEqual(heard[0]?.notice.deliveryId, heard[2]?.notice.deliveryId);
});

test.each([
  // Its vault is missing in the answer, and with it what lies there.
  ["a vault that isn't reached", { away: 1, others: undefined }],
  ["a keeper that says nothing", { instead: "" }],
])("%s is told of after half an hour and taken back", async (_, trouble) => {
  const others = [{ category: "SshKey", title: "root key" }];
  const says: Says = { others };
  const { socket } = await keeperOf(says);
  const { heard } = await during(
    socket,
    works(),
    Effect.gen(function* story() {
      yield* round;
      Object.assign(says, trouble);
      yield* rounds(29);
      Object.assign(says, { away: 0, others });
      delete says.instead;
      yield* round;
      Object.assign(says, trouble);
      yield* rounds(35);
      Object.assign(says, { away: 0, others });
      delete says.instead;
      yield* rounds(2);
    })
  );
  // The key in the vault stays said all the while.
  assert.deepEqual(
    heard.map(({ functionId, notice }) => notice.title ?? functionId),
    [
      "Something in \u201CPersonal logins\u201D is no login",
      "iii can't fill in your logins at the moment",
      "notify::withdraw",
    ]
  );
});

test("a foreign key is told of once, and too many addresses too", async () => {
  const says: Says = { foreign_key_at: START - MINUTE };
  const { socket } = await keeperOf(says);
  const { heard } = await during(
    socket,
    works(),
    Effect.gen(function* story() {
      yield* rounds(3);
      says.instead = `${JSON.stringify({ error: { code: "TOO_MANY_ADDRESSES" } })}\n`;
      yield* findAtKeeper(SHOP).pipe(Effect.ignore);
      delete says.instead;
      yield* rounds(3);
    })
  );
  assert.deepEqual(
    heard.map(({ notice }) => notice.title),
    [
      "Somebody gave iii a key for another vault",
      "iii holds back your logins for a while",
    ]
  );
});

const held = (count: number, why = "big") =>
  Array.from({ length: count }, (_, one) => ({ title: `Login ${one}`, why }));

test("what is held back is told once the number stands still, and again only past the next power of two", async () => {
  const says: Says = { held: held(40, "unread") };
  const { socket } = await keeperOf(says);
  const { heard } = await during(
    socket,
    works(),
    Effect.gen(function* story() {
      yield* rounds(60);
      for (const count of [10, 12]) {
        says.held = held(count);
        yield* rounds(25);
      }
      yield* rounds(10);
      says.held = held(13);
      yield* rounds(40);
      says.held = held(25);
      yield* rounds(40);
    })
  );
  assert.deepEqual(
    heard.map(({ notice }) => notice.title),
    [
      "iii doesn't fill in 12 of your logins yet",
      "iii doesn't fill in 25 of your logins yet",
    ]
  );
  assert.equal(heard[0]?.notice.details?.split("\n").length, 12);
});

const long = (count: number) =>
  Array.from({ length: count }, (_, one) => ({
    at: START - 1,
    host: `${one}.${"h".repeat(50)}.example.com`,
    title: `${one} ${"t".repeat(80)}`,
    why: "big",
  }));

test("thousands of logins held back make a long answer, and no absence", async () => {
  const { socket } = await keeperOf({ held: long(3000), lines: long(500) });
  const { heard } = await during(socket, works(), rounds(40));
  assert.deepEqual(
    heard.map(({ notice }) => notice.title),
    ["iii doesn't fill in 3000 of your logins yet"]
  );
});

test("the vault is looked at every two hours although nobody signs in, and without a keeper nothing is", async () => {
  const { asked, socket } = await keeperOf({});
  await during(socket, works(), rounds(240));
  assert.equal(asked.filter((ask) => ask === "find").length, 2);
  const { heard } = await during("/nowhere/ask.sock", works(), rounds(60));
  assert.deepEqual(heard, []);
});
