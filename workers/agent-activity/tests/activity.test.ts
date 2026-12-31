import assert from "node:assert/strict";

import { Effect } from "effect";
import { waitFor } from "iii-effect";
import { test } from "vitest";

import { InvalidWindow, list } from "../src/contracts.ts";
import * as stock from "../src/stock.ts";
import {
  at,
  chat,
  content,
  engine,
  from,
  iso,
  need,
  read,
  sources,
  to,
} from "./stand-ins.ts";

const HOUR = 3_600_000;
const listening = (...options: Parameters<typeof engine>) => {
  const made = engine(...options);
  made.listenedSince(from - 25 * HOUR);
  return made;
};
const answer = async (made: ReturnType<typeof engine>) => {
  const result = await made.ask();
  assert.equal(result._tag, "Success");
  const { items, coverage } = result.success;
  return {
    items,
    gaps: coverage.find((row) => row.source === "chats")?.gaps,
    coverage: Object.fromEntries(
      coverage.map((row) => [row.source, `${row.status}/${row.reason}`])
    ),
    chats: items
      .filter((item) => item.kind === "chat")
      .map((item) => [item.evidence.session_id, item.outcome, item.turns]),
  };
};

test("reads the five stock functions it names and nothing else", () => {
  assert.equal(list.readOnly, true);
  assert.deepEqual(
    Object.values(stock)
      .map((spec) => spec.id)
      .toSorted(),
    sources
  );
});

test("a chat is one item: its title, its agent and how it stood at the end of the day", async () => {
  const made = listening();
  await made.ends({ turn_id: "t_1", timestamp: at(5), status: "failed" });
  await made.ends({ turn_id: "t_2", timestamp: at(10) });
  const { items, coverage } = await answer(made);
  assert.deepEqual(items, [
    {
      source: "chats",
      id: "chat/one",
      at: iso(at(10)),
      kind: "chat",
      outcome: "finished",
      title: "Repair the lamp",
      agent: "claude-code",
      turns: 2,
      evidence: {
        function_id: "harness::on-turn-completed",
        session_id: "one",
        turn_id: "t_2",
      },
    },
  ]);
  assert.equal(coverage.chats, "complete/recorded");
});

test("a chat that went on after the day keeps what it did in it", async () => {
  const made = listening({
    "session::list": () => ({
      sessions: [{ ...chat, status: "working", updated_at: to + 1000 }],
    }),
  });
  await made.ends({ timestamp: at(10) });
  await made.ends({ turn_id: "t_2", timestamp: to + 500, status: "failed" });
  const { chats } = await answer(made);
  assert.deepEqual(chats, [["one", "finished", 1]]);
});

test("a new title moves no chat into the day or out of it", async () => {
  const made = listening({
    "session::list": () => ({
      sessions: [
        { ...chat, updated_at: to + 1000 },
        { ...chat, session_id: "renamed only", updated_at: at(30) },
      ],
    }),
  });
  await made.ends({ timestamp: at(10) });
  const { chats } = await answer(made);
  assert.deepEqual(chats, [["one", "finished", 1]]);
});

test("sub-agents are not chats, however many there are", async () => {
  const made = listening();
  await made.ends({});
  for (let i = 0; i < 120; i += 1) {
    const byField = i % 2 === 0;
    // One after another, as the engine delivers them.
    // oxlint-disable-next-line no-await-in-loop -- the order is what is tested
    const { noted } = await made.ends({
      session_id: `sub_${i}`,
      turn_id: `t_sub_${i}`,
      ...(byField
        ? { parent_session_id: "one" }
        : { parent: { session_id: "one" } }),
    });
    assert.equal(noted, false);
  }
  const { chats } = await answer(made);
  assert.deepEqual(chats, [["one", "finished", 1]]);
});

test.each([
  [{ status: "completed" }, "finished"],
  [{ status: "failed" }, "failed"],
  [{ status: "cancelled" }, "stopped"],
  [{ status: "completed", open_asks: 1 }, "asked"],
  [{ status: "completed", terminal: false }, "continues"],
  [{ status: "a status iii adds" }, "unknown"],
])("a turn that ended as %j is %s", async (ended, outcome) => {
  const made = listening();
  await made.ends(ended);
  const { chats } = await answer(made);
  assert.deepEqual(chats, [["one", outcome, 1]]);
});

test("a turn that ends again later keeps its first end, and is one turn", async () => {
  const made = listening();
  await made.ends({ terminal: false, timestamp: at(10) });
  await made.ends({ terminal: false, timestamp: at(10) });
  await made.ends({ status: "cancelled", timestamp: at(500) });
  const early = await made.ask({ from: iso(from), to: iso(at(400)) });
  assert.equal(early._tag, "Success");
  assert.equal(early.success.items[0]?.outcome, "continues");
  const { chats } = await answer(made);
  assert.deepEqual(chats, [["one", "stopped", 1]]);
});

test("a turn over the edge of the day belongs to both sides", async () => {
  const made = listening({
    "session::list": () => ({
      sessions: [{ ...chat, updated_at: to + 60_000 }],
    }),
  });
  await made.begins({ timestamp: at(1300) });
  await made.ends({ timestamp: to + 60_000 });
  const before = await made.ask();
  const after = await made.ask({ from: iso(to), to: iso(to + 120_000) });
  const across = await made.ask({
    from: iso(at(1400)),
    to: iso(at(1410)),
  });
  assert.deepEqual(
    [before, after, across].map((result) =>
      result._tag === "Success"
        ? result.success.items.map((item) => [
            item.outcome,
            item.turns,
            item.at,
          ])
        : result
    ),
    [
      [["running", 1, iso(at(1300))]],
      [["finished", 1, iso(to + 60_000)]],
      [["running", 1, iso(at(1400))]],
    ]
  );
});

test("a chat at work again after a finished turn is at work", async () => {
  const made = listening();
  await made.begins({ timestamp: at(5) });
  await made.ends({ timestamp: at(10) });
  await made.begins({ turn_id: "t_2", timestamp: at(20) });
  const { chats } = await answer(made);
  assert.deepEqual(chats, [["one", "running", 2]]);
});

test("ends that arrive together are all kept", async () => {
  const made = listening({
    "session::list": () => ({
      sessions: Array.from({ length: 5 }, (_, i) => ({
        ...chat,
        session_id: `s_${i}`,
      })),
    }),
  });
  await Promise.all(
    Array.from({ length: 5 }, async (_, i) => {
      await made.ends({ session_id: `s_${i}`, turn_id: `t_${i}` });
    })
  );
  const { chats } = await answer(made);
  assert.equal(chats.length, 5);
});

test("only the engine's delivery for its own observer is noted", async () => {
  const made = listening();
  assert.deepEqual(await made.ends({}, "someone else's"), { noted: false });
  const { chats } = await answer(made);
  assert.deepEqual(chats, []);
});

test("a turn's reply is in no record", async () => {
  const made = listening();
  await made.ends({ result: content });
  const record = made.has(iso(at(10)).slice(0, 13));
  assert.ok(record.includes("t_1"));
  assert.ok(!record.includes(content));
});

test("what iii's list does not name is left out: deleted, a side chat, another harness's helper", async () => {
  const made = listening({ "session::list": () => ({ sessions: [] }) });
  await made.ends({});
  const { chats, coverage } = await answer(made);
  assert.deepEqual(chats, []);
  assert.equal(coverage.chats, "complete/recorded");
});

test("before it listened, a chat's latest state stands in and the answer says so", async () => {
  const states = [
    ["done", undefined, "finished"],
    ["done", "stopped", "stopped"],
    ["done", "awaiting answer", "asked"],
    ["done", "another reason", "unknown"],
    ["error", content, "failed"],
    ["working", "running tools", "running"],
    ["paused", undefined, "unknown"],
    ["idle", undefined, undefined],
  ] as const;
  const made = engine({
    "session::list": () => ({
      sessions: states.map(([status, status_reason], i) => ({
        ...chat,
        session_id: `s_${i}`,
        status,
        ...(status_reason !== undefined && { status_reason }),
      })),
    }),
  });
  made.listenedSince(to);
  const { chats, coverage } = await answer(made);
  assert.deepEqual(
    chats.map(([, outcome]) => outcome),
    states.flatMap((state) => (state[2] === undefined ? [] : [state[2]]))
  );
  assert.equal(coverage.chats, "partial/not_recorded_yet");
});

test("a worker that never listened answers from the snapshot", async () => {
  const { chats, coverage } = await answer(engine());
  assert.deepEqual(chats, [["one", "finished", undefined]]);
  assert.equal(coverage.chats, "partial/not_recorded_yet");
});

test("a stretch it was away in is said, and only in windows it touches", async () => {
  const away = engine();
  away.listenedSince(from - 25 * HOUR, [{ from: at(30), to: at(40) }]);
  const awaySaid = await answer(away);
  assert.equal(awaySaid.coverage.chats, "partial/interrupted");
  const before = engine();
  before.listenedSince(from - 49 * HOUR, [
    { from: from - 26 * HOUR, to: from - 25 * HOUR },
  ]);
  const beforeSaid = await answer(before);
  assert.equal(beforeSaid.coverage.chats, "complete/recorded");
});

test("a start leaves a gap from the last signs of life, whatever is noted first", async () => {
  const made = engine();
  await made.start();
  assert.deepEqual(made.observed, [
    "harness::on-turn-started",
    "harness::on-turn-completed",
  ]);
  // Alive until minute 30, then away. A turn is noted before the new start writes its sign.
  made.listenedSince(from - 25 * HOUR, [], at(30));
  made.dies();
  await made.ends({ timestamp: at(900) });
  await made.start();
  const early = await made.ask({ from: iso(from), to: iso(at(28)) });
  const late = await made.ask({ from: iso(at(31)), to: iso(at(60)) });
  assert.deepEqual(
    [early, late].map((result) =>
      result._tag === "Success" ? result.success.coverage[0]?.reason : result
    ),
    ["recorded", "interrupted"]
  );
  assert.equal(late._tag, "Success");
  assert.equal(late.success.coverage[0]?.gaps?.[0]?.from, iso(at(29)));
});

test("until a start has written its sign of life, no day passes for whole", async () => {
  const made = listening();
  made.dies();
  const today = await made.ask({
    from: iso(Date.now() - HOUR),
    to: iso(Date.now()),
  });
  assert.equal(today._tag, "Success");
  assert.equal(today.success.coverage[0]?.reason, "interrupted");
  await made.start();
  const day = await answer(made);
  assert.equal(day.coverage.chats, "complete/recorded");
});

test("a silence is a gap even while nobody noticed it", async () => {
  const made = engine();
  made.listenedSince(from - 25 * HOUR, [], at(30));
  const { coverage } = await answer(made);
  assert.equal(coverage.chats, "partial/interrupted");
});

test("starts that follow each other are one gap", async () => {
  const made = listening();
  for (let i = 0; i < 3; i += 1) {
    made.dies();
    // oxlint-disable-next-line no-await-in-loop -- one start after the other is what is tested
    await made.start();
  }
  assert.equal(made.gaps().length, 1);
});

test("a turn that could not be written leaves a gap, also when later ones were", async () => {
  const made = listening();
  made.stateAway(true);
  const lost = await made.ends({ timestamp: at(10) }).catch(() => "lost");
  assert.equal(lost, "lost");
  made.stateAway(false);
  await made.ends({ turn_id: "t_2", timestamp: at(20) });
  const around = { from: iso(at(9)), to: iso(at(11)) };
  const pending = await made.ask(around);
  await made.start();
  assert.equal(made.gaps().length, 1);
  const written = await made.ask(around);
  assert.deepEqual(
    [pending, written].map((result) =>
      result._tag === "Success" ? result.success.coverage[0]?.reason : result
    ),
    ["interrupted", "interrupted"]
  );
});

test("a connection that came back leaves a gap from before it was lost", async () => {
  const made = engine();
  const alive = Date.now() - 30_000;
  made.listenedSince(from - 25 * HOUR, [], alive);
  await made.runUntil("the gap", () => made.gaps().length > 0, true);
  assert.equal(made.gaps()[0]?.from, alive - 60_000);
});

test("a question waits for the note that is being written", async () => {
  const made = listening();
  made.stateAway(true);
  const written = made.ends({ timestamp: at(10) });
  await Effect.runPromise(
    waitFor("the first try to fail", () => made.order.includes("away"))
  );
  const asked = answer(made);
  made.stateAway(false);
  await written;
  const { chats, coverage } = await asked;
  // Without the wait it would have read before the second try, and missed the turn.
  assert.deepEqual(chats, [["one", "finished", 1]]);
  assert.equal(coverage.chats, "complete/recorded");
});

test("a chat that begins while the question is answered is not taken for deleted", async () => {
  const made = listening();
  await made.ends({});
  await answer(made);
  // The list comes after the notes, so whatever is in the notes was there when it was read.
  assert.ok(made.order.lastIndexOf("notes") < made.order.indexOf("list"));
});

test("hours nobody can ask for any more are forgotten, a weekend's too", async () => {
  const made = listening();
  const old = [10, 12, 30].map((days) => Date.now() - days * 24 * HOUR);
  for (const timestamp of [...old, at(10)]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as the engine delivers them
    await made.ends({ timestamp });
  }
  const kept = () =>
    [...old, at(10)].map((time) =>
      made.has(iso(time).slice(0, 13)).includes("t_1")
    );
  assert.deepEqual(kept(), [true, true, true, true]);
  await made.runUntil("the old hours to go", () =>
    kept()
      .slice(0, 3)
      .every((is) => !is)
  );
  assert.deepEqual(kept(), [false, false, false, true]);
});

test("what was running when the worker first ran may be missing for a day", async () => {
  const made = engine();
  made.listenedSince(from - HOUR, [{ from: at(30), to: at(40) }]);
  const { coverage, gaps } = await answer(made);
  assert.deepEqual(gaps, [{ from: iso(at(30)), to: iso(at(40)) }]);
  assert.equal(coverage.chats, "partial/not_recorded_yet");
});

test("what is older than the notes reach is said not to be recorded", async () => {
  const made = engine();
  made.listenedSince(1);
  const day = 24 * HOUR;
  const known = Date.now() - 8 * day;
  const reasons = await Promise.all(
    [known + 60_000, known - 60_000].map(async (start) => {
      const result = await made.ask({ from: iso(start), to: iso(start + 1) });
      return result._tag === "Success"
        ? result.success.coverage[0]?.reason
        : result;
    })
  );
  assert.deepEqual(reasons, ["recorded", "not_recorded_yet"]);
});

test("chats come from every page the day reaches into, and one that moved is found again", async () => {
  let reads = 0;
  const made = listening({
    "session::list": ({ cursor }) => {
      reads += 1;
      if (cursor !== undefined) {
        return {
          sessions: [chat, { ...chat, session_id: "old", updated_at: 1 }],
          next_cursor: "even more",
        };
      }
      return {
        sessions: [
          { ...chat, session_id: "new" },
          ...(reads > 1 ? [{ ...chat, session_id: "moved" }] : []),
        ],
        next_cursor: "more",
      };
    },
  });
  await made.ends({});
  await made.ends({ session_id: "moved", turn_id: "t_2" });
  const { chats, coverage } = await answer(made);
  assert.deepEqual(new Set(chats.map(([id]) => id)), new Set(["moved", "one"]));
  assert.equal(coverage.chats, "complete/recorded");
  assert.equal(reads, 3);
});

test("more chats than are read are said to be cut", async () => {
  const made = listening({
    "session::list": () => ({ sessions: [chat], next_cursor: "more" }),
  });
  await made.ends({});
  const { chats, coverage } = await answer(made);
  assert.deepEqual(chats, [["one", "finished", 1]]);
  assert.equal(coverage.chats, "partial/page_limit");
});

test("without iii's chat list no chat is named, as nothing tells it from a sub-agent", async () => {
  const made = listening({ "session::list": () => {} });
  await made.ends({});
  const { items, coverage } = await answer(made);
  assert.deepEqual(items, []);
  assert.equal(coverage.chats, "unknown/unavailable");
});

test("a chat from before iii named the agent has the one its metadata names, else iii", async () => {
  const { harness: _harness, ...earlier } = chat;
  const made = listening({
    "session::list": () => ({
      sessions: [
        { ...earlier, metadata: { agent: "codex" } },
        { ...earlier, session_id: "two" },
      ],
    }),
  });
  await made.ends({});
  await made.ends({ session_id: "two", turn_id: "t_2" });
  const { items } = await answer(made);
  assert.deepEqual(
    items.map((item) => item.agent),
    ["codex", "iii"]
  );
});

test("what waits on the person has its kind and chat, however long it waits", async () => {
  const { items, coverage } = await read({
    "harness::needs-you::list": () => ({
      items: [
        need,
        { ...need, id: "old", kind: "approval", since_ms: 5 },
        { ...need, id: "later", since_ms: to },
      ],
    }),
  });
  assert.deepEqual(
    items.map((item) => [
      item.id,
      item.waiting_for,
      item.waiting_on,
      item.title,
      item.agent,
      item.evidence.session_id,
    ]),
    [
      ["waiting/old", "approval", "person", "Plan the trip", "codex", "two"],
      [
        "waiting/ny_q_3_two.q",
        "question",
        "person",
        "Plan the trip",
        "codex",
        "two",
      ],
    ]
  );
  assert.equal(
    coverage.find((row) => row.source === "waiting")?.reason,
    "snapshot_only"
  );
});

test("more waits than fit are said to be cut", async () => {
  const { items, coverage } = await read({
    "harness::needs-you::list": () => ({
      items: Array.from({ length: 101 }, (_, i) => ({ ...need, id: `${i}` })),
    }),
  });
  assert.equal(items.length, 100);
  assert.equal(
    coverage.find((row) => row.source === "waiting")?.reason,
    "row_limit"
  );
});

test.each([
  ["reversed", iso(to), iso(from)],
  ["empty", iso(from), iso(from)],
  ["longer than allowed", iso(to - 48 * HOUR - 1), iso(to)],
  ["without a zone", "2026-01-30T00:00:00", "2026-01-31T00:00:00"],
  ["only a date", "2026-01-30", "2026-01-31"],
  ["not a time", "yesterday", "today"],
])(
  "a window that is %s is refused before any source is asked",
  async (_what, start, end) => {
    const made = engine();
    const result = await made.ask({ from: start, to: end });
    assert.equal(result._tag, "Failure");
    assert.ok(result.failure instanceof InvalidWindow);
    assert.deepEqual(made.calls, []);
  }
);

test("a day named in the person's time zone is that day", async () => {
  const made = engine();
  made.listenedSince(Date.now() - 3 * 24 * HOUR);
  const day = Date.parse(
    `${iso(Date.now() - 24 * HOUR).slice(0, 10)}T00:00:00Z`
  );
  const text = iso(day).slice(0, 10);
  await made.ends({ timestamp: day - HOUR });
  const result = await made.ask({
    from: `${text}T00:00:00+01:00`,
    to: `${text}T12:00:00+01:00`,
  });
  assert.equal(result._tag, "Success");
  assert.equal(result.success.items[0]?.at, iso(day - HOUR));
});
