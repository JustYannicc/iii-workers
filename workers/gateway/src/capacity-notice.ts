// Tells the person, on their device, that a limit of all accounts of one kind will be used up soon
// at the pace they are used, or is. Once for each time that happens, a restart included, taken back
// once it is over, and only where iii's notify worker has a device.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Option, Semaphore } from "effect";
import { KeyValueStore } from "effect/persistence";
import {
  deviceTakesNotices,
  noticeToDevice,
  takingBack,
} from "iii-effect-adapters/device-notice";

import { dryWithin, firstReset, quotaRunway } from "./capacity-quota.ts";
import type { Dry, KnownUse, Limit } from "./capacity-quota.ts";
import { defaultWarningHours } from "./capacity-settings.ts";
import { Spell, spellAt } from "./capacity-spell.ts";
import type { Look } from "./capacity-spell.ts";
import { readSamples } from "./capacity-store.ts";
import type { CapacitySample, Runway } from "./capacity.ts";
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

type Kept = typeof Spell.Type;

/** The most notices one limit goes on asking for: a queue that never takes any back fills no store. */
const MOST_OWED = 20;

/** What is to be taken back once `next`, or nothing, stands in the place of `kept`. */
const owedAfter = (kept: Kept | undefined, next: Kept | undefined) => {
  if (kept === undefined) {
    return [];
  }
  const { deliveryId, over, owed = [] } = kept;
  // The notice of one that is over is among them already, unless it was taken back.
  return over === true || deliveryId === next?.deliveryId
    ? owed
    : [...owed, deliveryId].slice(-MOST_OWED);
};

/** Ends a time of running dry: from here on it does not count as told, after a restart either. */
const endSpell = Effect.fnUntraced(function* endSpell(
  slot: string,
  kept: Kept | undefined
) {
  if (kept !== undefined) {
    const store = yield* spells;
    const owed = owedAfter(kept, undefined);
    yield* store.set(slot, { ...kept, over: true, owed });
  }
});

/**
 * Looks at one limit of one kind of account: whether the queue has a new notice of it, did not take
 * it, or was not asked. `say` has the words, asked for only where there is something to say. What is
 * over is only written down here, for `takeBackOver`.
 */
const lookAt = Effect.fnUntraced(function* lookAt(
  slot: string,
  look: Look,
  say: (dry: Dry) => ReturnType<typeof dryWords>
) {
  const { dry } = look;
  const store = yield* spells;
  const kept = Option.getOrUndefined(yield* store.get(slot));
  const before = kept?.over === true ? undefined : kept;
  const spell = spellAt(before, look, `dry-${randomUUID()}`);
  if (spell === undefined) {
    yield* endSpell(slot, kept);
    return "quiet";
  }
  const now: Kept = { ...spell, owed: owedAfter(kept, spell) };
  // Written down first, in one piece with what it takes the place of: after a restart in between,
  // the queue is asked for both under the same ids.
  yield* store.set(slot, now);
  if (dry === undefined || now.told) {
    return "quiet";
  }
  const { deliveryId } = now;
  if (!(yield* noticeToDevice({ ...say(dry), deliveryId }))) {
    return "not taken";
  }
  yield* store.set(slot, { ...now, told: true });
  return "told";
});

// Two looks at once would each send a message.
const looks = Semaphore.makeUnsafe(1);

const slotOf = (instance: string, kind: string, limit: Limit) =>
  `dry/${instance}/${kind}/${limit}`;
const kindsOf = (sample: CapacitySample) =>
  new Set(sample.accounts.map(({ kind }) => kind));

/**
 * Looks at every kind of account of an instance, and tells of each that newly runs dry. `at` is what
 * the notice calls the instance, where the gateway has several. `takeBackOver` follows once every
 * instance was looked at.
 */
export const tellDryAccounts = Effect.fnUntraced(
  function* tellDryAccounts(instance: string, at?: string) {
    const {
      capacityPaceHours,
      capacitySampleMinutes,
      capacityWarningHours: hours = defaultWarningHours,
      timeZone,
    } = yield* settings.get;
    // At zero hours the person wants none: those that stand go.
    const wantsNone = hours === 0;
    if (!(wantsNone || (yield* deviceTakesNotices))) {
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
    const store = yield* spells;
    let told = 0;
    for (const kind of kindsOf(latest)) {
      const looksAt = [
        { hours, limit: "long", paceHours: capacityPaceHours },
        { ...SESSION, hours: Math.min(hours, SESSION.hours), limit: "session" },
      ] as const;
      let longDry = Infinity;
      for (const { hours: ahead, limit, paceHours } of looksAt) {
        const slot = slotOf(instance, kind, limit);
        if (wantsNone) {
          yield* endSpell(slot, Option.getOrUndefined(yield* store.get(slot)));
          continue;
        }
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
          slot,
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

/** Takes back what one limit owes, and keeps written down what the queue did not take. */
const settle = Effect.fnUntraced(function* settle(
  slot: string,
  takeBack: ReturnType<typeof takingBack>
) {
  const store = yield* spells;
  const kept = Option.getOrUndefined(yield* store.get(slot));
  if (kept === undefined) {
    return;
  }
  const { owed = [], ...rest } = kept;
  if (owed.length === 0 && rest.over !== true) {
    return;
  }
  const left: string[] = [];
  for (const id of owed) {
    if (!(yield* takeBack(id))) {
      left.push(id);
    }
  }
  if (left.length > 0) {
    yield* store.set(slot, { ...rest, owed: left });
    return;
  }
  yield* rest.over === true ? store.remove(slot) : store.set(slot, rest);
});

/**
 * Takes back every notice of these instances that is over. After all of them were looked at, so that
 * no warning waits for it, and also where the queue did not take one. What it does not take back
 * stays written down for the next time.
 */
export const takeBackOver = Effect.fnUntraced(
  function* takeBackOver(instances: readonly string[]) {
    const takeBack = takingBack();
    for (const instance of instances) {
      const latest = (yield* readSamples(instance)).at(-1);
      const slots = [...(latest === undefined ? [] : kindsOf(latest))].flatMap(
        (kind) => [
          slotOf(instance, kind, "long"),
          slotOf(instance, kind, "session"),
        ]
      );
      for (const slot of slots) {
        yield* settle(slot, takeBack);
      }
    }
  },
  Semaphore.withPermits(looks, 1)
);
