// gateway::resets::use-when-empty: one test for each thing that has to hold before a saved reset is sent,
// since a used one is gone. Claude is a stand-in throughout.
import assert from "node:assert/strict";

import { Effect } from "effect";
import type { Schema } from "effect";
import { call, memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { deviceQueue } from "iii-effect-adapters/testing/device-notice";
import { stateKeys, stateSet } from "iii-effect/state";
import { test } from "vitest";

import {
  ResetRefused,
  resetsUsed,
  resetUseWhenEmpty,
} from "../src/contracts.ts";
import { claudeActive, FIXTURE_NOW } from "./fixtures.ts";
import { assertNothingPrivate } from "./harness.ts";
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
/** Two Claude accounts, each with an answer of its own. */
const both = (one: Told, other: Told | "silent" | "signed-out") => {
  const organization = "22222222-2222-4333-8444-555555555555";
  return world({
    answersOf: {
      [CLAUDE]: { [USAGE_URL]: usage(one) },
      [second.auth_index]:
        other === "silent" || other === "signed-out"
          ? { [PROFILE_URL]: said({}, other === "silent" ? 500 : 401) }
          : {
              [PROFILE_URL]: said({
                account: { uuid: "88888888-8888-4777-8666-555555555555" },
                organization: { name: "Second", uuid: organization },
              }),
              [USAGE_URL]: usage(other),
              [CLAIM_URL.replace(
                /organizations\/[^/]+/u,
                `organizations/${organization}`
              )]: said({ result: "reset" }),
            },
    },
    files: [claudeActive, second],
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

test("an account that cannot be read counts as having room, a signed-out one does not count", async () => {
  assert.equal(await nothing(both({}, "silent")), "others_have_room");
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

test("a record somebody else changed stops it, instead of making room for a second use", async () => {
  const state = memoryState();
  const from = empty({}, { state });
  await answered(from);
  const listed = await from.run(call(stateKeys, { scope: "gateway.resets" }));
  assert.ok(listed._tag === "Success");
  const key = listed.success.keys.find((name) =>
    name.startsWith("when-empty/")
  );
  assert.ok(key !== undefined);
  const forged = later(1, state);
  await forged.run(
    call(stateSet, {
      key,
      scope: "gateway.resets",
      value: { mark: "0".repeat(64), uses: [] },
    })
  );
  const refused = await look(forged);
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof ResetRefused
  );
  assert.equal(refused.failure.reason, "no_record");
  assert.deepEqual(forged.spends(), []);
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
  assert.deepEqual(listed.success.uses, [
    {
      at: new Date(FIXTURE_NOW).toISOString(),
      label,
      left: 1,
      outcome: "reset",
    },
  ]);
});
