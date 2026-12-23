// Tells the person, through iii's notify worker, what only they can do about their sign-ins: one
// that ends soon, and one that stopped working. Everything new since the last look goes in one
// message, each once: again only when the account worked in between, or on the last day of one told
// about earlier. An attempt is written down before it is made: one that surely reached nobody is made
// again at the next look, one that may have arrived once more a day later, and then no more.
import { Clock, Effect, Option, Result, Schema, Semaphore } from "effect";
import { call, neverLanded, sayOnChange } from "iii-effect";

import { accountsOf, keyOf } from "./accounts.ts";
import { notifyPerson } from "./callees.ts";
import { connectionsAt, consolesFrom } from "./consoles.ts";
import type { Ends } from "./contracts.ts";
import { dayNamed } from "./ends.ts";
import { collection } from "./records.ts";
import { settings } from "./settings.ts";
import { accountsIncludingSteps } from "./steps-accounts.ts";

const MINUTE = 60_000;
const DAY = 86_400_000;
/** A sign-in left open, or a restart, can make an account look signed out for a moment. */
const SETTLES = 9 * MINUTE;
/** A sign-in that keeps dropping (some sites end one twice a day) is told of once a week. */
const AGAIN = 7 * DAY;

const Note = Schema.Struct({
  about: Schema.Literals(["ends", "last_day", "signed_out"]),
  /** When this was first seen (epoch ms). */
  seen_at: Schema.Finite,
  /** When the person was told (epoch ms); none while it settles or the message did not go out. */
  told_at: Schema.optionalKey(Schema.Finite),
  /** Whether that message arrived is not known. */
  unsure: Schema.optionalKey(Schema.Literal(true)),
  /** It worked again since the person was told it was signed out. */
  worked: Schema.optionalKey(Schema.Literal(true)),
});
type Told = typeof Note.Type;
const told = collection("connect.told", Note);

/**
 * Why an account needs its person right after something they did on the page themselves, which
 * told them there: a sign-in left open or not confirmed, a removal or a sign-out that did not go
 * through.
 */
const THEIR_OWN: ReadonlySet<string> = new Set([
  "functions.not-removed",
  "steps.sign-out-unanswered",
  "steps.wrong-person",
  "steps.wrong-person-unanswered",
  "web-accounts.reason.never-signed-in",
  "web-accounts.reason.not-confirmed",
  "web-accounts.reason.sign-in-incomplete",
]);

/** An account as the message needs it. */
export interface Watched {
  /** Why it needs its person: the sentence connect's page says, and the phrase it is. */
  readonly because?:
    | { readonly key: string; readonly text: string }
    | undefined;
  readonly display_name?: string | undefined;
  readonly ends?: typeof Ends.Type | undefined;
  readonly service: string;
  readonly site_blocked?: true | undefined;
  readonly status: "connected" | "needs_sign_in";
}

/** What there is to tell of an account now, given what was told of it before. */
export const aboutNow = (
  row: Watched,
  before: Told | undefined,
  now: number
): Told["about"] | undefined => {
  if (row.status === "needs_sign_in") {
    // An address the server's own settings refuse is nothing a sign-in can mend.
    return row.site_blocked === true || THEIR_OWN.has(row.because?.key ?? "")
      ? undefined
      : "signed_out";
  }
  if (row.ends?.soon !== true) {
    return undefined;
  }
  const last = Date.parse(row.ends.at) - now < DAY;
  const toldEarlier =
    before?.about === "last_day" ||
    (before?.about === "ends" && now - (before.told_at ?? now) > 2 * DAY);
  return last && toldEarlier ? "last_day" : "ends";
};

/** What to keep of an account after this look, `before` itself when nothing changed. */
export const noteNow = (
  before: Told | undefined,
  about: Told["about"] | undefined,
  now: number
): Told | undefined => {
  const recently =
    before?.about === "signed_out" &&
    before.told_at !== undefined &&
    now - before.told_at < AGAIN;
  if (about === undefined) {
    if (!recently || before.worked === true) {
      return recently ? before : undefined;
    }
    return { ...before, worked: true };
  }
  const same = before?.about === about && (before.worked !== true || recently);
  return same ? before : { about, seen_at: now };
};

/** One account's line, in the message. */
export const lineFor = (
  { because, display_name: name, ends }: Watched,
  service: string
): string => {
  const who =
    name === undefined || name === service ? service : `${service} (${name})`;
  if (ends === undefined) {
    return `${who} needs you. ${because?.text ?? "Sign in again."}`;
  }
  const day = dayNamed(ends.at);
  if (ends.open_app === true) {
    return `${who} stops around ${day}. Open ${service} on your phone to keep it.`;
  }
  return `${who} ends ${ends.latest ? "by" : "on"} ${day}. Renew it before then.`;
};

/** Every account, with why connect's page says it needs its person. */
const watched = Effect.gen(function* watching() {
  const reasons = new Map(
    (yield* accountsOf()).map((record) => [
      keyOf(record.service, record.account),
      record.reason?.id,
    ])
  );
  return (yield* accountsIncludingSteps()).map((row) => {
    const key = keyOf(row.service, row.account);
    const { reason } = row;
    const because =
      reason === undefined || Schema.is(Schema.String)(reason)
        ? { key: reasons.get(key) ?? "", text: reason ?? "Sign in again." }
        : reason;
    return { key, row: { ...row, because } satisfies Watched };
  });
});

/** Whether a message about it goes out now. */
const isDue = (note: Told, about: Told["about"] | undefined, now: number) => {
  if (about === undefined) {
    return false;
  }
  if (note.told_at !== undefined) {
    return note.unsure === true && now - note.told_at >= DAY;
  }
  return about !== "signed_out" || now - note.seen_at >= SETTLES;
};

// Two looks at once (the schedule's and a check a person asked for) would each send a message.
const looks = Semaphore.makeUnsafe(1);
const TELLING = "telling the person about their sign-ins";

/** Look at every account, and tell the person what is new. `nameOf` names a service for them. */
export const tellPerson = Effect.fnUntraced(
  function* tellPerson(nameOf: (service: string) => string) {
    const { tell_person: wanted } = yield* settings.get;
    if (!wanted) {
      return 0;
    }
    const now = yield* Clock.currentTimeMillis;
    const due: {
      readonly key: string;
      readonly note: Told;
      readonly row: Watched;
    }[] = [];
    for (const { key, row } of yield* watched) {
      const before = Option.getOrUndefined(yield* told.get(key));
      const about = aboutNow(row, before, now);
      const note = noteNow(before, about, now);
      if (note === undefined) {
        if (before !== undefined) {
          yield* told.remove(key);
        }
      } else {
        if (note !== before) {
          yield* told.set(key, note);
        }
        if (isDue(note, about, now)) {
          due.push({ key, note, row });
        }
      }
    }
    if (due.length === 0) {
      return 0;
    }
    // Until its answer is here, a message may have arrived. The second one is the last.
    const keep = (noteOf: (note: Told) => Told) =>
      Effect.forEach(due, ({ key, note }) => told.set(key, noteOf(note)), {
        discard: true,
      });
    const sentOnce = ({ unsure: _unsure, ...note }: Told): Told => ({
      ...note,
      told_at: now,
    });
    yield* keep((note) =>
      note.unsure === true
        ? sentOnce(note)
        : { ...note, told_at: now, unsure: true }
    );
    const [home] = consolesFrom(process.env.CONNECT_CONSOLE_URLS).consoles;
    const link = home === undefined ? {} : { link: connectionsAt(home) };
    const sent = yield* call(
      notifyPerson,
      {
        ...link,
        body: `${due
          .map(({ row }) => lineFor(row, nameOf(row.service)))
          .join("\n")}\nIn iii: Connections.`,
        title:
          due.length === 1
            ? "A connection needs you"
            : `${due.length} connections need you`,
      },
      { timeout: "40 seconds" }
    ).pipe(Effect.result);
    if (Result.isSuccess(sent)) {
      yield* sayOnChange(TELLING, undefined);
      yield* keep(sentOnce);
      return due.length;
    }
    const { failure } = sent;
    yield* sayOnChange(
      TELLING,
      failure._tag === "CallFailed" ? failure.code : failure._tag
    );
    if (failure._tag === "NowhereToTell" || neverLanded(failure)) {
      yield* keep((note) => note);
    }
    return 0;
  },
  Semaphore.withPermits(looks, 1)
);

/** An account is gone or has another name: what its person was told goes, or goes with it. */
export const moveTold = Effect.fnUntraced(function* moveTold(
  service: string,
  account: string,
  to?: string
) {
  const key = keyOf(service, account);
  const note = yield* told.get(key);
  if (Option.isNone(note)) {
    return;
  }
  if (to !== undefined) {
    yield* told.set(keyOf(service, to), note.value);
  }
  yield* told.remove(key);
});
