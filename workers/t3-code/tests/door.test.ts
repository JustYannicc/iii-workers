import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { IncomingMessage, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { Clock, Duration, Effect, Layer, Schema } from "effect";
import type { Scope } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { sessionOf } from "../src/chat/ids.ts";
import { keepFate } from "../src/chat/record.ts";
import { chatAbout } from "../src/chat/stock.ts";
import { chatOrigin } from "../src/contracts.ts";
import { DOOR_CALLS, doorCall } from "../src/door/calls.ts";
import type { DoorCall } from "../src/door/calls.ts";
import { openDoor } from "../src/door/listener.ts";
import { markFromT3, originLive } from "../src/door/origin.ts";

interface Asked {
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly method?: string;
  readonly path: string;
}

const readCounts = Schema.decodeUnknownSync(
  Schema.Struct({
    hello: Schema.optional(Schema.Int),
    not_on_the_list: Schema.optional(Schema.Int),
  })
);

const OK = { "content-type": "application/json", host: "127.0.0.1:9430" };

const readAnswer = Schema.decodeUnknownSync(
  Schema.Tuple([Schema.instanceOf(IncomingMessage)])
);

const askWhole = (
  socketPath: string,
  { body, headers, method, path: at }: Asked
) =>
  Effect.promise(async () => {
    const sent = request({
      headers: headers ?? OK,
      method: method ?? "POST",
      path: at,
      socketPath,
    });
    sent.end(method === "GET" ? undefined : (body ?? "{}"));
    const [response] = readAnswer(await once(sent, "response"));
    return {
      body: await text(response),
      length: response.headers["content-length"],
      status: response.statusCode,
    };
  });

const ask = (socketPath: string, asked: Asked) =>
  askWhole(socketPath, asked).pipe(
    Effect.map(({ body, status }) => ({ body, status }))
  );

const rename = doorCall({
  input: Schema.Struct({ id: Schema.String, title: Schema.String }),
  longest: 1000,
  name: "rename",
  output: Schema.Struct({ renamed: Schema.String }),
  run: ({ id }) => Effect.succeed({ renamed: id }),
});

/** Why the chat counts as T3 Code's; "no" when it does not. */
const whyFromT3 = (session_id: string) =>
  call(chatOrigin, { session_id }).pipe(
    Effect.map(({ because, from_t3 }) => {
      assert.equal(from_t3, because !== undefined);
      return because ?? "no";
    })
  );

/** What iii knows of a chat, as far as its origin goes. */
interface About {
  readonly forked_from?: string;
  readonly metadata?: Readonly<Record<string, Schema.Json>>;
}

const LINE = "100 millis";

const withDoor = async <A, E>(
  calls: readonly DoorCall[],
  use: (
    socket: string,
    events: readonly WideEvent[]
  ) => Effect.Effect<A, E, IIIWorker | Scope.Scope>,
  chats: ReadonlyMap<string, About> = new Map()
) => {
  const folder = mkdtempSync(path.join(tmpdir(), "t3-door-"));
  const socket = path.join(folder, "iii.sock");
  const events: WideEvent[] = [];
  try {
    await Effect.runPromise(
      Effect.scoped(
        openDoor(socket, calls, { every: LINE }).pipe(
          Effect.andThen(use(socket, events))
        )
      ).pipe(
        Effect.provide(
          serve(
            originLive,
            implement(chatAbout, ({ session_id }) =>
              Effect.sync(() => {
                const about = chats.get(session_id);
                return about === undefined
                  ? null
                  : { meta: { title: "", ...about } };
              })
            )
          ).pipe(
            Layer.provideMerge(
              testLayer({
                name: "t3-code",
                onEvent: (event) => {
                  events.push(event);
                },
              })
            )
          )
        )
      )
    );
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
};

test("a call on the list is answered, and only this user and its group reach the socket", async () => {
  await withDoor(DOOR_CALLS, (socket) =>
    Effect.gen(function* greeting() {
      assert.deepEqual(yield* ask(socket, { path: "/v1/hello" }), {
        body: '{"version":1}',
        status: 200,
      });
      assert.equal(statSync(socket).mode.toString(8).slice(-3), "660");
    })
  );
});

test("a call off the list is refused, whatever it names", async () => {
  await withDoor(DOOR_CALLS, (socket) =>
    Effect.gen(function* refusing() {
      for (const at of [
        "/v1/approval::resolve",
        "/v1/harness::send",
        "/v1/shell::exec",
        "/v1/hello/",
        "/v1/hello?call=shell::exec",
        "/v1/../v1/hello",
        "/v1/",
        "/hello",
        "/",
      ]) {
        assert.deepEqual(
          yield* ask(socket, { path: at }),
          { body: '{"refused":"not_on_the_list"}', status: 404 },
          at
        );
      }
      const read = yield* ask(socket, { method: "GET", path: "/v1/hello" });
      assert.equal(read.status, 404);
    })
  );
});

test("a field that names a function, a worker or tools refuses the call instead of being left out", async () => {
  await withDoor([rename], (socket) =>
    Effect.gen(function* refusing() {
      const good = { id: "a", title: "b" };
      const sent = (body: Schema.Json) =>
        ask(socket, { body: JSON.stringify(body), path: "/v1/rename" });
      assert.equal((yield* sent(good)).status, 200);
      for (const more of [
        { function_id: "shell::exec" },
        { worker: "shell" },
        { tools: ["shell::exec"] },
        { target: { function: "shell::exec" } },
        { metadata: {} },
      ]) {
        assert.deepEqual(yield* sent({ ...good, ...more }), {
          body: '{"refused":"bad_input"}',
          status: 400,
        });
      }
      assert.equal((yield* sent({ id: "a" })).status, 400);
      const broken = yield* ask(socket, { body: "{", path: "/v1/rename" });
      assert.equal(broken.status, 400);
    })
  );
});

test("a web page in T3 Code's browser gets nothing, and neither does another host name", async () => {
  await withDoor(DOOR_CALLS, (socket) =>
    Effect.gen(function* refusing() {
      for (const headers of [
        { ...OK, origin: "http://127.0.0.1:9430" },
        { ...OK, origin: "null" },
        { ...OK, host: "page.example" },
        { ...OK, host: "127.0.0.1.page.example" },
      ]) {
        const { status } = yield* ask(socket, { headers, path: "/v1/hello" });
        assert.equal(status, 403);
      }
      // What a form or a plain fetch can send without asking first.
      const plain = yield* ask(socket, {
        headers: { ...OK, "content-type": "text/plain" },
        path: "/v1/hello",
      });
      assert.equal(plain.status, 400);
    })
  );
});

test("too much is refused, and what was sent stays out of the log", async () => {
  await withDoor([rename], (socket, events) =>
    Effect.gen(function* refusing() {
      const long = yield* ask(socket, {
        body: JSON.stringify({ id: "a", title: "x".repeat(1_100_000) }),
        path: "/v1/rename",
      });
      assert.equal(long.status, 413);
      yield* ask(socket, {
        body: JSON.stringify({ id: "a", secret_plan: "words", title: "b" }),
        path: "/v1/rename",
      });
      yield* waitFor("the line about both", () =>
        JSON.stringify(events).includes("bad_input")
      );
      assert.ok(!JSON.stringify(events).includes("secret_plan"));
    })
  );
});

test("a chat T3 Code wrote in says so for good, and so does a thread's own copy", async () => {
  const chats = new Map<string, About>([
    ["s_1", {}],
    ["s_plain", { metadata: { model: "m" } }],
    ["s_spawned", { metadata: { parent_session_id: "s_1" } }],
    ["s_below", { metadata: { parent_session_id: "s_spawned" } }],
    ["s_side", { metadata: { side_chat_of: "s_2" } }],
    ["s_fork", { forked_from: sessionOf("mcp:thread") }],
    ["s_own", { metadata: { parent_session_id: "s_plain" } }],
    ["s_orphan", { metadata: { parent_session_id: "s_gone" } }],
    ["s_two", { forked_from: "s_1", metadata: { side_chat_of: "s_gone" } }],
    ["s_odd", { metadata: { parent_session_id: 7 } }],
    ["s_round", { metadata: { parent_session_id: "s_trip" } }],
    ["s_trip", { metadata: { parent_session_id: "s_round" } }],
  ]);
  await withDoor(
    [],
    () =>
      Effect.gen(function* marking() {
        assert.equal(yield* whyFromT3("s_1"), "no");
        yield* markFromT3("s_1");
        // A chat of a thread's own is on record before T3 hears of it.
        yield* keepFate("s_2", "begun");
        // Marks of another version, which nobody here can read.
        yield* call(stateSet, {
          key: "s_3",
          scope: "t3-code-origins",
          value: 1,
        });
        yield* call(stateSet, {
          key: "s_4",
          scope: "t3-code-chats",
          value: { other: "form" },
        });
        const why = {
          s_1: "written",
          s_2: "written",
          s_3: "written",
          s_4: "written",
          s_below: "came_from_one",
          s_fork: "came_from_one",
          s_gone: "not_known",
          s_odd: "not_known",
          s_orphan: "not_known",
          s_own: "no",
          s_plain: "no",
          s_round: "no",
          s_side: "came_from_one",
          s_spawned: "came_from_one",
          s_two: "came_from_one",
          [sessionOf("mcp:thread")]: "copy",
        };
        for (const [id, because] of Object.entries(why)) {
          assert.equal(yield* whyFromT3(id), because, id);
        }
      }),
    chats
  );
});

test("without its folder the door waits, and opens once the folder is there", async () => {
  await withDoor(DOOR_CALLS, (first) =>
    Effect.gen(function* waiting() {
      const folder = path.join(path.dirname(first), "later");
      const socket = path.join(folder, "iii.sock");
      yield* openDoor(socket, DOOR_CALLS, { again: "20 millis" }).pipe(
        Effect.forkScoped
      );
      yield* Effect.sync(() => {
        mkdirSync(folder);
      });
      yield* waitFor("the socket", () => existsSync(socket));
      const { status } = yield* ask(socket, { path: "/v1/hello" });
      assert.equal(status, 200);
    })
  );
});

test("however often the door is tried, one timer counts what came in", async () => {
  await withDoor(DOOR_CALLS, (first) =>
    Effect.gen(function* trying() {
      const socket = path.join(path.dirname(first), "never", "iii.sock");
      const again = Duration.millis(5);
      const every = Duration.hours(1);
      const waits: number[] = [];
      const clock = yield* Clock.Clock;
      const noting: Clock.Clock = {
        currentTimeMillis: clock.currentTimeMillis,
        currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
        currentTimeNanos: clock.currentTimeNanos,
        currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
        monotonicTimeNanos: clock.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
        sleep: (duration) => {
          waits.push(Duration.toMillis(duration));
          return clock.sleep(duration);
        },
      };
      const waitsOf = (duration: Duration.Duration) =>
        waits.filter((one) => one === Duration.toMillis(duration)).length;
      yield* openDoor(socket, DOOR_CALLS, { again, every }).pipe(
        Effect.provideService(Clock.Clock, noting),
        Effect.forkScoped
      );
      yield* waitFor("five tries", () => waitsOf(again) >= 5);
      assert.equal(waitsOf(every), 1);
    })
  );
});

test("a call without fields takes none, and answers in one piece", async () => {
  await withDoor(DOOR_CALLS, (socket) =>
    Effect.gen(function* nothing() {
      for (const body of [
        '{"function_id":"harness::send"}',
        "[]",
        "[1]",
        '"text"',
        "1",
        "null",
        "",
      ]) {
        const { status } = yield* ask(socket, { body, path: "/v1/hello" });
        assert.equal(status, 400, body);
      }
      const { body, length, status } = yield* askWhole(socket, {
        path: "/v1/hello",
      });
      assert.equal(status, 200);
      // The server's own check reads it without knowing HTTP's chunks.
      assert.equal(body, '{"version":1}');
      assert.equal(length, String(body.length));
    })
  );
});

test("each call has a longest input of its own", async () => {
  await withDoor([...DOOR_CALLS, rename], (socket) =>
    Effect.gen(function* measuring() {
      const { status } = yield* ask(socket, {
        body: `{"id":"${"x".repeat(200)}"}`,
        path: "/v1/hello",
      });
      assert.equal(status, 413);
      const long = JSON.stringify({ id: "a", title: "x".repeat(900) });
      const taken = yield* ask(socket, { body: long, path: "/v1/rename" });
      assert.equal(taken.status, 200);
    })
  );
});

/**
 * What the machine T3 Code runs beside asks before it opens the way here, and the answers it takes,
 * to the letter: with any other word the way stays shut. Its list is `REFUSED` in the check of the
 * deployment that has one; a change here is a change there.
 */
const CHECKED = [
  ["/v1/hello", OK, "{}", 200, '{"version":1}'],
  ["/v1/harness::send", OK, "{}", 404, '{"refused":"not_on_the_list"}'],
  ["/", OK, "{}", 404, '{"refused":"not_on_the_list"}'],
  [
    "/v1/hello",
    { ...OK, origin: "http://127.0.0.1:9430" },
    "{}",
    403,
    '{"refused":"not_from_here"}',
  ],
  [
    "/v1/hello",
    { ...OK, host: "iii.example" },
    "{}",
    403,
    '{"refused":"not_from_here"}',
  ],
  [
    "/v1/hello",
    OK,
    '{"function_id":"harness::send"}',
    400,
    '{"refused":"bad_input"}',
  ],
] as const;

test("the check that opens the way gets the very words it waits for", async () => {
  await withDoor(DOOR_CALLS, (socket) =>
    Effect.gen(function* checking() {
      for (const [at, headers, body, status, words] of CHECKED) {
        assert.deepEqual(yield* askWhole(socket, { body, headers, path: at }), {
          body: words,
          length: String(words.length),
          status,
        });
      }
    })
  );
});

test("whoever calls without end fills no log", async () => {
  await withDoor(DOOR_CALLS, (socket, events) =>
    Effect.gen(function* flooding() {
      yield* Effect.forEach(
        Array.from({ length: 1000 }, (_, at) =>
          at % 2 === 0 ? "/v1/hello" : "/v1/nothing"
        ),
        (at) => ask(socket, { path: at }),
        { concurrency: 50, discard: true }
      );
      const counted = () =>
        events.flatMap(({ door }) => {
          const { hello = 0, not_on_the_list: refused = 0 } = readCounts(door);
          return [hello + refused];
        });
      yield* waitFor(
        "all of them in the log",
        () => counted().reduce((all, one) => all + one, 0) === 1000
      );
      assert.ok(events.length < 50, `${events.length} lines`);
    })
  );
});
