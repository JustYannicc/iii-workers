// Tells the person, on their device, that a limit of all accounts of one kind will be used up soon
// at the pace they are used, or is. Once for each time that happens, a restart included, and only
// where iii's notify worker has a device.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Option, Semaphore } from "effect";
import { KeyValueStore } from "effect/persistence";
import {
  deviceTakesNotices,
  noticeToDevice,
} from "iii-effect-adapters/device-notice";

import { dryWithin, firstReset, quotaRunway } from "./capacity-quota.ts";
import type { Dry, KnownUse, Limit } from "./capacity-quota.ts";
import { defaultWarningHours } from "./capacity-settings.ts";
import { Spell, spellAt } from "./capacity-spell.ts";
import type { Look } from "./capacity-spell.ts";
import { readSamples } from "./capacity-store.ts";
import type { Runway } from "./capacity.ts";
import { settings } from "./settings.ts";

const MINUTE_MS = 60_000;
/** Five hours are gone and back again soon: their pace is the last hour's, and told late. */
const SESSION = { hours: 2, paceHours: 1 } as const;
const spells = Effect.gen(function* spellStore() {
  const kv = yield* KeyValueStore.KeyValueStore;
  return KeyValueStore.toSchemaStore(kv, Spell);
});

const KINDS = new Map([
  ["antigravity", "Antigravity"],
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["gemini", "Gemini"],
  ["xai", "xAI"],
]);

const LENGTHS = [
  [43_200, "monthly limit"],
  [10_080, "weekly limit"],
  [1440, "daily limit"],
  [300, "5-hour limit"],
] as const;

/** What a limit is called, where every account's is as long as the others'. */
const limitName = (known: readonly KnownUse[], limit: Limit) => {
  if (limit === "session") {
    return "5-hour limit";
  }
  const lengths = new Set(known.flatMap(({ minutes }) => minutes ?? []));
  const [length = 0] = lengths;
  // A month is 30 days or a day more.
  const name = LENGTHS.find(
    ([minutes]) =>
      length === minutes || (minutes === 43_200 && length > minutes)
  );
  return (lengths.size === 1 ? name?.[1] : undefined) ?? "limit";
};

const dayAndTime = (at: number, timeZone: string) => {
  const parts = new Map(
    new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      timeZone,
      year: "numeric",
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, value])
  );
  return {
    day: `${parts.get("day")}.${parts.get("month")}.${parts.get("year")}`,
    time: `${parts.get("hour")}:${parts.get("minute")}`,
  };
};

/** 16:40 today, 25.12.2026, 09:00 on any other day, by the gateway's own clock. */
const clock = (at: number, now: number, timeZone: string) => {
  const { day, time } = dayAndTime(at, timeZone);
  return day === dayAndTime(now, timeZone).day ? time : `${day}, ${time}`;
};

const everyone = (count: number) => {
  if (count === 1) {
    return "The account";
  }
  return count === 2 ? "Both accounts" : `All ${count} accounts`;
};

/** What the person reads. `at` is the instance, where there are several. */
export const dryWords = ({
  at,
  dry,
  limit,
  now,
  runway,
  timeZone,
}: {
  readonly at?: string | undefined;
  readonly dry: Dry;
  readonly limit: string;
  readonly now: number;
  readonly runway: Runway;
  readonly timeZone: string;
}) => {
  const kind = KINDS.get(runway.kind) ?? runway.kind;
  const name = at === undefined ? kind : `${kind} on ${at}`;
  const who = everyone(runway.accounts.length);
  const isOne = runway.accounts.length === 1;
  // The resets before a forecast's end are counted in it: only the one after it is a way out.
  const after =
    runway.backAt === undefined ? undefined : Date.parse(runway.backAt);
  const reset = dry.usedUp ? firstReset(runway, now) : after;
  const back =
    reset === undefined ? "" : ` First reset ${clock(reset, now, timeZone)}.`;
  if (dry.usedUp) {
    return {
      body: `${who} ${isOne ? "has" : "have"} nothing left of it.${back} In iii: Models.`,
      title: `${name}: ${limit} used up`,
      urgency: "urgent",
    } as const;
  }
  const { paceHours } = runway;
  const pace = paceHours === 1 ? "hour" : `${paceHours} hours`;
  return {
    body: `${who} ${isOne ? "runs" : "run"} out around ${clock(dry.at, now, timeZone)} at the pace of the last ${pace}.${back} In iii: Models.`,
    title: `${name}: ${limit} runs out soon`,
    urgency: "normal",
  } as const;
};

/**
 * Looks at one limit of one kind of account: whether the queue has a new notice of it, did not take
 * it, or was not asked. `say` has the words, asked for only where there is something to say.
 */
const lookAt = Effect.fnUntraced(function* lookAt(
  slot: string,
  look: Look,
  say: (dry: Dry) => ReturnType<typeof dryWords>
) {
  const { dry } = look;
  const store = yield* spells;
  const before = Option.getOrUndefined(yield* store.get(slot));
  const spell = spellAt(before, look, `dry-${randomUUID()}`);
  if (spell === undefined) {
    yield* before === undefined ? Effect.void : store.remove(slot);
    return "quiet";
  }
  // Written down first: after a restart in between, the queue is asked under the same id.
  yield* store.set(slot, spell);
  if (dry === undefined || spell.told) {
    return "quiet";
  }
  const { deliveryId } = spell;
  if (!(yield* noticeToDevice({ ...say(dry), deliveryId }))) {
    return "not taken";
  }
  yield* store.set(slot, { ...spell, told: true });
  return "told";
});

// Two looks at once would each send a message.
const looks = Semaphore.makeUnsafe(1);

/**
 * Looks at every kind of account of an instance, and tells of each that newly runs dry. `at` is what
 * the notice calls the instance, where the gateway has several.
 */
export const tellDryAccounts = Effect.fnUntraced(
  function* tellDryAccounts(instance: string, at?: string) {
    const {
      capacityPaceHours,
      capacitySampleMinutes,
      capacityWarningHours: hours = defaultWarningHours,
      timeZone,
    } = yield* settings.get;
    if (hours === 0 || !(yield* deviceTakesNotices)) {
      return 0;
    }
    const now = yield* Clock.currentTimeMillis;
    const samples = yield* readSamples(instance);
    const latest = samples.at(-1);
    // An older reading says nothing of now: the proxy was away.
    if (
      latest === undefined ||
      now - latest.at > 2 * capacitySampleMinutes * MINUTE_MS
    ) {
      return 0;
    }
    let told = 0;
    for (const kind of new Set(latest.accounts.map((each) => each.kind))) {
      const looksAt = [
        { hours, limit: "long", paceHours: capacityPaceHours },
        { ...SESSION, hours: Math.min(hours, SESSION.hours), limit: "session" },
      ] as const;
      let longDry = Infinity;
      for (const { hours: ahead, limit, paceHours } of looksAt) {
        const quota = quotaRunway(samples, kind, limit, now, paceHours);
        if (quota === undefined) {
          continue;
        }
        const { known, runway } = quota;
        const dry = dryWithin(runway, ahead, now);
        // Five hours that end no sooner than the longer limit are no news beside it.
        const isNews = dry !== undefined && dry.at < longDry;
        longDry = limit === "long" ? (dry?.at ?? Infinity) : longDry;
        const came = yield* lookAt(
          `dry/${instance}/${kind}/${limit}`,
          { accounts: known, dry: isNews ? dry : undefined, limit, now },
          (end) =>
            dryWords({
              at,
              dry: end,
              limit: limitName(known, limit),
              now,
              runway,
              timeZone,
            })
        );
        // A queue in trouble is asked once a look: each wait would hold the sample up.
        if (came === "not taken") {
          return told;
        }
        told += came === "told" ? 1 : 0;
      }
    }
    return told;
  },
  Semaphore.withPermits(looks, 1)
);
