// gateway::resets::use-when-empty: one test for each thing that has to hold before a saved reset is sent,
// since a used one is gone. Claude is a stand-in throughout.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Fiber, Option, Predicate, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, memoryState, waitFor } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { deviceQueue } from "iii-effect-adapters/testing/device-notice";
import { stateKeys, stateSet } from "iii-effect/state";
import { onTestFinished, test, vi } from "vitest";

import {
  ResetRefused,
  resetsAllow,
  resetsUsed,
  resetUseWhenEmpty,
} from "../src/contracts.ts";
import { notesIn } from "../src/resets-note.ts";
import { claudeActive, FIXTURE_NOW } from "./fixtures.ts";
import { assertNothingPrivate, noteInMemory } from "./harness.ts";
import type { Answer } from "./harness.ts";
import {
  CLAIM_URL,
  CLAUDE,
  grant,
  PROFILE_URL,
  said,
  USAGE_URL,
  world,
} from "./resets-fixtures.ts";

const HOUR = 3_600_000;
const inHours = (hours: number, from = FIXTURE_NOW) =>
  new Date(from + hours * HOUR).toISOString();

const decodeSlot = Schema.decodeUnknownOption(
  Schema.Struct({ key: Schema.String, scope: Schema.String })
);

interface Told {
  readonly grants?: Schema.JsonArray;
  readonly now?: number;
  readonly renews?: string | null;
  readonly used?: number | null;
}

/** What Claude says of an account: how much of the week is used, when it renews, and its resets. */
const usage = ({
  grants = [grant({ ends_at: inHours(100) })],
  now = FIXTURE_NOW,
  renews = inHours(48, now),
  used = 100,
}: Told = {}) =>
  said({
    cedar_ember: { eligible: true, grants },
    five_hour: { resets_at: inHours(1, now), utilization: 100 },
    // A model's own limit says nothing of the account's week.
    limits: [
      {
        kind: "weekly_scoped",
        percent: 100,
        resets_at: inHours(48, now),
        scope: { model: { display_name: "Fable" } },
      },
    ],
    seven_day: { resets_at: renews, utilization: used },
  });

type World = ReturnType<typeof world>;
const empty = (
  told: Told = {},
  given: NonNullable<Parameters<typeof world>[0]> = {}
) =>
  world({
    files: [claudeActive],
    resetNote: noteInMemory(true),
    ...present(told.now),
    ...given,
    answers: { [USAGE_URL]: usage(told), ...given.answers },
  });
const present = (now: number | undefined) => (now === undefined ? {} : { now });

const look = async ({ run }: World) => await run(call(resetUseWhenEmpty, {}));
const answered = async (from: World) => {
  const result = await look(from);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};
/** It says why, and nothing was sent. */
const nothing = async (from: World) => {
  const { nothing: why, used } = await answered(from);
  assert.equal(used, undefined);
  assert.deepEqual(from.spends(), []);
  return why;
};

test("an account whose week is used up gets the reset that ends first, once", async () => {
  const from = empty({
    grants: [
      grant({ ends_at: inHours(300), id: "late" }),
      grant({ ends_at: inHours(100), id: "soon" }),
    ],
  });
  const { used } = await answered(from);
  assert.deepEqual(used, {
    at: new Date(FIXTURE_NOW).toISOString(),
    label: `claude-${CLAUDE.slice(0, 6)}`,
    left: 3,
    outcome: "reset",
  });
  const [spend, ...more] = from.spends();
  assert.deepEqual(more, []);
  assert.equal(spend?.url, CLAIM_URL);
  assert.match(spend.data ?? "", /"grant_id":"soon"/u);
  assert.deepEqual(from.cleared, [{ auth_index: CLAUDE }]);
  const [event] = await from.eventsOf(resetUseWhenEmpty.id);
  assert.match(JSON.stringify(event), /"resetWhenEmpty":\{"used"/u);
  assertNothingPrivate(JSON.stringify(from.events));
});

/** Used-up Claude with a reset, and nobody has allowed anything. */
const notAllowed = (caller: string) => {
  const resetNote = noteInMemory();
  const from = world({
    answers: { [USAGE_URL]: usage() },
    caller,
    files: [claudeActive],
    resetNote,
  });
  return { ...from, resetNote };
};

test.each(["harness", "browser:models", "iii-cli:call"])(
  "until the person allowed it nothing happens for %s, and Claude is not even asked",
  async (caller) => {
    const from = notAllowed(caller);
    assert.equal(await nothing(from), "switched_off");
    assert.deepEqual(from.seen, []);
  }
);

test.each(["harness", "mcp-apps", "cron", "iii-cli:call", "agent-guard", null])(
  "%s cannot switch it on, and spends nothing by trying",
  async (caller) => {
    const from = world({
      answers: { [USAGE_URL]: usage() },
      caller,
      files: [claudeActive],
    });
    const tried = await from.run(
      Effect.gen(function* tryAll() {
        const asked = yield* Effect.result(call(resetsAllow, { on: true }));
        // Nor by writing where others can: the gateway reads its permission from neither.
        for (const key of ["when-empty", "allowed", "resets-when-empty"]) {
          yield* call(stateSet, {
            key,
            scope: "gateway.resets",
            value: { allowed: true, days: {}, on: true },
          });
        }
        return { asked, look: yield* call(resetUseWhenEmpty, {}) };
      })
    );
    assert.ok(tried._tag === "Success", JSON.stringify(tried));
    const { asked, look: after } = tried.success;
    assert.ok(asked._tag === "Failure" && asked.failure instanceof CallFailed);
    assert.equal(asked.failure.code, "denied");
    assert.equal(after.nothing, "switched_off");
    assert.deepEqual(from.spends(), []);
  }
);

test("the person switches it on and off on the page, and off holds for everybody", async () => {
  const page = notAllowed("browser:models");
  const press = async (on: boolean) =>
    await page.run(call(resetsAllow, { on }));
  const on = await press(true);
  assert.equal(on._tag, "Success");
  const agent = (now: number) =>
    empty({ now }, { caller: "harness", resetNote: page.resetNote });
  const { used } = await answered(agent(FIXTURE_NOW));
  assert.equal(used?.outcome, "reset");
  const off = await press(false);
  assert.equal(off._tag, "Success");
  assert.equal(await nothing(agent(FIXTURE_NOW + 48 * HOUR)), "switched_off");
});

test("switched off while the accounts are read, nothing is sent any more", async () => {
  const note = noteInMemory(true);
  let reads = 0;
  const allowed = {
    ...note.allowed,
    read: Effect.sync(() => {
      reads += 1;
      return reads === 1;
    }),
  };
  const from = empty({}, { resetNote: { ...note, allowed } });
  assert.equal(await nothing(from), "switched_off");
});

test("switched off while a reset is on its way, the person is told of that one", async () => {
  const from = empty(
    {},
    {
      answers: { [CLAIM_URL]: said({ result: "reset" }, 200, 20) },
      caller: "browser:models",
    }
  );
  const result = await from.run(
    Effect.gen(function* offMeanwhile() {
      const using = yield* Effect.forkChild(call(resetUseWhenEmpty, {}));
      yield* waitFor("the reset on its way", () => from.spends().length === 1);
      const off = yield* call(resetsAllow, { on: false });
      yield* TestClock.adjust("20 seconds");
      const { used } = yield* Fiber.join(using);
      return { again: yield* call(resetsAllow, { on: false }), off, used };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.off, { on: false, underway: true });
  assert.equal(result.success.used?.outcome, "reset");
  assert.deepEqual(result.success.again, { on: false });
});

test("noting a use never writes the switch, so another gateway cannot turn it on again", async () => {
  const note = noteInMemory(true);
  const days = {
    ...note.days,
    // Turned off through the other gateway right before this one notes the use.
    write: (next: Readonly<Record<string, number>>) =>
      note.allowed.write(false).pipe(Effect.andThen(note.days.write(next))),
  };
  await answered(empty({}, { resetNote: { ...note, days } }));
  assert.equal(await Effect.runPromise(note.allowed.read), false);
});

test("99 percent is used up, 98 is not", async () => {
  const { used } = await answered(empty({ used: 99 }));
  assert.equal(used?.outcome, "reset");
  assert.equal(await nothing(empty({ used: 98 })), "none_used_up");
});

test("neither used-up five hours nor a used-up limit of one model count", async () => {
  assert.equal(await nothing(empty({ used: 12 })), "none_used_up");
});

test("a week that renews within 12 hours is waited for, and so is one that does not say when", async () => {
  assert.equal(await nothing(empty({ renews: inHours(12) })), "renews_soon");
  assert.equal(await nothing(empty({ renews: null })), "renews_soon");
  const { used } = await answered(empty({ renews: inHours(12.1) }));
  assert.equal(used?.outcome, "reset");
});

test("a reset that does not say it refills the week, or cannot be used now, is left alone", async () => {
  const unfit = [
    { clears: ["five_hour"] },
    { clears: [], type: "unheard_of" },
    { gives_back_weekly: true },
    { paused: true },
    { starts_at: inHours(1) },
    { cooldown_until: inHours(1) },
    { usable_now: false },
    { ends_at: inHours(-1) },
    { resets_left: 0 },
  ];
  const answers = await Promise.all(
    unfit.map(async (other) => await nothing(empty({ grants: [grant(other)] })))
  );
  assert.deepEqual(
    answers,
    unfit.map(() => "no_reset")
  );
});

test("Codex is never asked and never used", async () => {
  const from = world({
    answers: { [USAGE_URL]: usage({ grants: [] }) },
    resetNote: noteInMemory(true),
  });
  assert.equal(await nothing(from), "no_reset");
  assert.ok(from.calls.every(({ url }) => url.includes("api.anthropic.com")));
});

const second = {
  ...claudeActive,
  auth_index: "dddddd4444444444",
  email: "second@example.com",
  id: "claude-second.json",
  name: "claude-second.json",
};
/** What Claude's sign-in check answers for an account that is not read, and how the proxy lists it. */
const UNREAD = {
  refused: { listed: {}, status: 401 },
  "signed-out": { listed: { unavailable: true }, status: 401 },
  silent: { listed: {}, status: 500 },
} as const;

/** Two Claude accounts, each with an answer of its own. */
const both = (
  one: Told,
  other: Told | keyof typeof UNREAD | { readonly raw: Answer },
  given: NonNullable<Parameters<typeof world>[0]> = {}
) => {
  const organization = "22222222-2222-4333-8444-555555555555";
  const unread = Predicate.isString(other) ? UNREAD[other] : undefined;
  const told = Predicate.isString(other) ? {} : other;
  return world({
    resetNote: noteInMemory(true),
    ...given,
    answersOf: {
      [CLAUDE]: { [USAGE_URL]: usage(one) },
      [second.auth_index]:
        unread === undefined
          ? {
              [PROFILE_URL]: said({
                account: { uuid: "88888888-8888-4777-8666-555555555555" },
                organization: { name: "Second", uuid: organization },
              }),
              [USAGE_URL]: "raw" in told ? told.raw : usage(told),
              [CLAIM_URL.replace(
                /organizations\/[^/]+/u,
                `organizations/${organization}`
              )]: said({ result: "reset" }),
            }
          : { [PROFILE_URL]: said({}, unread.status) },
    },
    files: [claudeActive, { ...second, ...unread?.listed }],
  });
};

test("nothing is used while another account has room, from 97 percent on it has none", async () => {
  assert.equal(await nothing(both({}, { used: 96.9 })), "others_have_room");
  const { used } = await answered(both({}, { grants: [], used: 97 }));
  assert.equal(used?.outcome, "reset");
});

test("a reset that ends within a day is used although another account has room", async () => {
  const soon = { grants: [grant({ ends_at: inHours(24) })] };
  const { used } = await answered(both(soon, { used: 10 }));
  assert.equal(used?.outcome, "reset");
});

test("an account that cannot be read counts as having room, one the proxy lists as signed out does not count", async () => {
  assert.equal(await nothing(both({}, "silent")), "others_have_room");
  // Its token may just be about to be renewed.
  assert.equal(await nothing(both({}, "refused")), "others_have_room");
  const { used } = await answered(both({}, "signed-out"));
  assert.equal(used?.outcome, "reset");
});

const sentTo = async (from: World) => {
  await answered(from);
  return from.spends().map(({ auth_index }) => auth_index);
};

test("of two used-up accounts the one that waits longest gets it, unless a reset would be lost", async () => {
  assert.deepEqual(await sentTo(both({}, { renews: inHours(90) })), [
    second.auth_index,
  ]);
  const lostSoon = { grants: [grant({ ends_at: inHours(20) })] };
  assert.deepEqual(await sentTo(both(lostSoon, { renews: inHours(90) })), [
    CLAUDE,
  ]);
});

test("ten chats at once use one reset, and the other nine hear of it", async () => {
  const from = empty();
  const result = await from.run(
    Effect.all(
      Array.from({ length: 10 }, () => call(resetUseWhenEmpty, {})),
      { concurrency: "unbounded" }
    )
  );
  assert.ok(result._tag === "Success");
  assert.equal(from.spends().length, 1);
  assert.equal(
    result.success.filter(({ used }) => used !== undefined).length,
    1
  );
  assert.equal(
    result.success.filter(({ lately }) => lately?.outcome === "reset").length,
    9
  );
});

const later = (hours: number, state: MemoryState, told: Told = {}) =>
  empty({ now: FIXTURE_NOW + hours * HOUR, ...told }, { state });

test("an account gets one a day, over a restart too", async () => {
  const state = memoryState();
  const first = await answered(empty({}, { state }));
  assert.equal(first.used?.outcome, "reset");
  assert.equal(await nothing(later(23.9, state)), "used_today");
  const next = await answered(later(24.1, state));
  assert.equal(next.used?.outcome, "reset");
});

test("a use without an answer is the day's one, and is not sent again while it is open", async () => {
  const state = memoryState();
  const lost = empty(
    {},
    { answers: { [CLAIM_URL]: said({ error: "?" }, 502) }, state }
  );
  const { used } = await answered(lost);
  assert.equal(used?.outcome, "no_answer");
  assert.equal(lost.spends().length, 1);
  assert.equal(await nothing(later(1, state)), "used_today");
  // Claude still lists that very reset with the same count: whether it was used, nobody knows.
  assert.equal(await nothing(later(30, state)), "used_today");
});

test("one that Claude did not take is the day's one as well", async () => {
  const state = memoryState();
  const { used } = await answered(
    empty(
      {},
      { answers: { [CLAIM_URL]: said({ result: "not_limited" }) }, state }
    )
  );
  assert.equal(used?.outcome, "not_needed");
  assert.equal(await nothing(later(1, state)), "used_today");
});

test("called again and again it asks Claude once in five minutes, and two calls at once use one", async () => {
  const from = empty({ used: 50 });
  const [first, again] = await from
    .run(Effect.all([call(resetUseWhenEmpty, {}), call(resetUseWhenEmpty, {})]))
    .then((result) => (result._tag === "Success" ? result.success : []));
  assert.equal(first?.nothing, "none_used_up");
  assert.equal(again?.nothing, "looked_just_now");
  assert.equal(from.calls.length, 2);
  // Two gateways on one engine, asked at the same time.
  const state = memoryState();
  const gateways = [empty({}, { state }), empty({}, { state })];
  const answers = await Promise.all(gateways.map(look));
  assert.equal(gateways.flatMap(({ spends }) => spends()).length, 1);
  assert.equal(
    answers.filter(
      (answer) => answer._tag === "Success" && answer.success.used !== undefined
    ).length,
    1
  );
});

test("a list that somebody deleted or damaged makes no room for a second use", async () => {
  const state = memoryState();
  const resetNote = noteInMemory(true);
  const from = empty({}, { resetNote, state });
  await answered(from);
  const listed = await from.run(call(stateKeys, { scope: "gateway.resets" }));
  assert.ok(listed._tag === "Success");
  const put = async (value: string | null) => {
    for (const key of listed.success.keys) {
      state("state::set", { key, scope: "gateway.resets", value });
    }
    return await look(empty({ now: FIXTURE_NOW + HOUR }, { resetNote, state }));
  };
  const deleted = await put(null);
  assert.ok(deleted._tag === "Success");
  assert.equal(deleted.success.nothing, "used_today");
  const damaged = await put("not a list");
  assert.ok(
    damaged._tag === "Failure" && damaged.failure instanceof ResetRefused
  );
  assert.equal(damaged.failure.reason, "no_record");
});

test("one subscription behind two instances still gets one a day", async () => {
  const resetNote = noteInMemory(true);
  const first = await answered(empty({}, { resetNote }));
  assert.equal(first.used?.outcome, "reset");
  // Another proxy: another list in iii's state, and the same account at Claude.
  assert.equal(
    await nothing(empty({ now: FIXTURE_NOW + HOUR }, { resetNote })),
    "used_today"
  );
});

test("while a reset may be on its way for one account, no other gets one", async () => {
  const state = memoryState();
  const page = both({}, {}, { answers: { [CLAIM_URL]: "silent" }, state });
  const input = await page.press(CLAUDE);
  void page.use(input);
  await vi.waitFor(() => {
    assert.equal(page.spends().length, 1);
  });
  assert.equal(await nothing(both({}, {}, { state })), "one_on_its_way");
});

test("without a note of its own nothing is sent", async () => {
  const from = empty(
    {},
    {
      resetNote: {
        ...noteInMemory(true),
        days: {
          ...noteInMemory().days,
          write: () => Effect.fail("no_record" as const),
        },
      },
    }
  );
  const refused = await look(from);
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof ResetRefused
  );
  assert.deepEqual(from.spends(), []);
});

test("the notes are files of their own: none yet allows nothing, a damaged one stops it", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "gateway-resets-"));
  onTestFinished(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  const beside = path.join(directory, "data");
  const { allowed, days } = notesIn(beside);
  assert.equal(await Effect.runPromise(allowed.read), false);
  assert.deepEqual(await Effect.runPromise(days.read), {});
  await Effect.runPromise(allowed.write(true));
  await Effect.runPromise(days.write({ account: 1 }));
  const again = notesIn(beside);
  assert.equal(await Effect.runPromise(again.allowed.read), true);
  assert.deepEqual(await Effect.runPromise(again.days.read), { account: 1 });
  for (const file of readdirSync(beside)) {
    writeFileSync(path.join(beside, file), '"yes"');
  }
  const damaged = await Effect.runPromise(
    Effect.all([Effect.flip(allowed.read), Effect.flip(days.read)])
  );
  assert.deepEqual(damaged, ["no_record", "no_record"]);
});

test("an account Claude says nothing of resets for counts by its week all the same", async () => {
  const silent = said({
    five_hour: { resets_at: inHours(1), utilization: 0 },
    seven_day: { resets_at: inHours(48), utilization: 100 },
  });
  const { used } = await answered(both({}, { raw: silent }));
  assert.equal(used?.outcome, "reset");
});

test("a thread may call it, and learns no address and no id", async () => {
  const from = empty({}, { caller: "harness" });
  const answer = await answered(from);
  assert.equal(answer.used?.outcome, "reset");
  assertNothingPrivate(JSON.stringify(answer));
});

test("each use is told of once, without the account outside iii, and the page can list it", async () => {
  const state = memoryState();
  const away = empty({}, { state });
  const { used } = await answered(away);
  assert.equal(used?.outcome, "reset");
  // No device was there then: the next look tells of it, and the one after that does not again.
  const { layer, queue } = deviceQueue();
  await answered(empty({ now: FIXTURE_NOW + HOUR }, { notify: layer, state }));
  const label = `claude-${CLAUDE.slice(0, 6)}`;
  const [notice, ...more] = queue.handed;
  assert.deepEqual(more, []);
  assert.equal(notice?.title, "Claude: a saved limit reset was used");
  assert.match(notice.body, /1 is left/u);
  assert.equal(notice.details, label);
  assert.ok(!`${notice.title}${notice.body}`.includes(label));
  await answered(
    empty({ now: FIXTURE_NOW + 2 * HOUR }, { notify: layer, state })
  );
  assert.equal(queue.handed.length, 1);
  const listed = await empty({}, { state }).run(call(resetsUsed, {}));
  assert.ok(listed._tag === "Success", JSON.stringify(listed));
  assert.equal(listed.success.on, true);
  assert.deepEqual(listed.success.uses, [
    {
      at: new Date(FIXTURE_NOW).toISOString(),
      label,
      left: 1,
      outcome: "reset",
    },
  ]);
});

/** iii's state, in which a person presses the first account's button right before its record is read the nth time. */
const pressedAtRead = (nth: number) => {
  const state = memoryState();
  let first: string | undefined;
  let reads = 0;
  const nosy: MemoryState = (id, payload) => {
    const slot = decodeSlot(payload);
    if (id === "state::get" && Option.isSome(slot)) {
      const { key, scope } = slot.value;
      first ??= key.startsWith("when-empty/") ? undefined : key;
      reads += key === first ? 1 : 0;
      if (key === first && reads === nth) {
        // Sent and answered already: only the count of its presses tells.
        state("state::set", { key, scope, value: { turn: 1, unanswered: [] } });
      }
    }
    return state(id, payload);
  };
  return nosy;
};

test.each([2, 3])(
  "a press while the accounts are read stops it, seen at read %i of the record",
  async (nth) => {
    const from = both(
      {},
      { renews: inHours(90) },
      { state: pressedAtRead(nth) }
    );
    assert.equal(await nothing(from), "one_on_its_way");
  }
);

test("a use that iii's state cannot note is not sent, and is that day's one", async () => {
  const state = memoryState();
  const resetNote = noteInMemory(true);
  const full: MemoryState = (id, payload) => {
    if (id === "state::compare-and-set") {
      throw new Error("no room");
    }
    return state(id, payload);
  };
  const from = empty({}, { resetNote, state: full });
  const refused = await look(from);
  assert.ok(refused._tag === "Failure", JSON.stringify(refused));
  assert.deepEqual(from.spends(), []);
  assert.equal(
    await nothing(empty({ now: FIXTURE_NOW + HOUR }, { resetNote, state })),
    "used_today"
  );
});
