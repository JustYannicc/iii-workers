// Tells the person, through iii's notify worker, what only they can do about their sign-ins: one
// that ends soon, one that stopped working, and a website's that could not be checked for long.
// Everything new since the last look goes in one message, each once: again only when the account
// worked in between, or on the last day of one told about earlier. An attempt is written down before
// it is made: one that surely reached nobody is made again at the next look, one that may have
// arrived once more a day later, and then no more.
import {
  Clock,
  Effect,
  Option,
  Result,
  Schema,
  Semaphore,
  Struct,
} from "effect";
import { call, sayOnChange } from "iii-effect";

import { accountsOf, keyOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { notifyPerson } from "./callees.ts";
import { connectionsAt, consolesFrom } from "./consoles.ts";
import type { Ends } from "./contracts.ts";
import { dayNamed } from "./ends.ts";
import { surelyNotTold } from "./nowhere-to-tell.ts";
import { collection } from "./records.ts";
import { settings } from "./settings.ts";
import { accountsIncludingSteps } from "./steps-accounts.ts";

const MINUTE = 60_000;
const DAY = 86_400_000;
/** A sign-in left open, or a restart, can make an account look signed out for a moment. */
const SETTLES = 9 * MINUTE;
/**
 * The most a sign-out of a website account waits while web-sessions still looks at it again by
 * itself: long enough by default for the first two of its looks, about two and five hours after the
 * site said so, and short enough that a real sign-out is told of within the day.
 */
const LOOKS_AGAIN = 6 * 60 * MINUTE;
/** A sign-in that keeps dropping (some sites end one twice a day) is told of once a week. */
const AGAIN = 7 * DAY;

const attempt = {
  /** When this was first seen (epoch ms). */
  seen_at: Schema.Finite,
  /** When the person was told (epoch ms); none while it settles or the message did not go out. */
  told_at: Schema.optionalKey(Schema.Finite),
  /** Whether that message arrived is not known. */
  unsure: Schema.optionalKey(Schema.Boolean),
};
/** What was told of an end, `at` which day, and whether that was the word on its last day. */
const EndNote = Schema.Struct({
  ...attempt,
  at: Schema.Finite,
  last_day: Schema.optionalKey(Schema.Literal(true)),
});
const SignedOutNote = Schema.Struct({
  ...attempt,
  /** It worked again since. */
  worked: Schema.optionalKey(Schema.Literal(true)),
  /** Told while it was still looked at again. An older connect ignores it. */
  may_pass: Schema.optionalKey(Schema.Literal(true)),
});
/** What was told of checks that could not finish, `since` when. */
const UncheckedNote = Schema.Struct({ ...attempt, since: Schema.String });
type EndTold = typeof EndNote.Type;
type UncheckedTold = typeof UncheckedNote.Type;
type SignedOutTold = typeof SignedOutNote.Type;
/** Kept apart, so an account that drops for a moment is not told of its end again. */
const Notes = Schema.Struct({
  ends: Schema.optionalKey(EndNote),
  signed_out: Schema.optionalKey(SignedOutNote),
  // An older connect ignores it, and drops it when it writes the note back.
  unchecked: Schema.optionalKey(UncheckedNote),
});
type Note = typeof Notes.Type;
const told = collection("connect.told", Notes);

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
  /** It works by a key its person gives: a new one keeps it, not a sign-in. */
  readonly by_key?: boolean;
  readonly display_name?: string | undefined;
  readonly ends?: typeof Ends.Type | undefined;
  /** For a website's account called signed out: it is still looked at again, and may come back. */
  readonly looks_again?: true | undefined;
  readonly service: string;
  readonly site_blocked?: true | undefined;
  readonly status: "connected" | "needs_sign_in";
  /** For a website's account: when a check of it last finished. */
  readonly checked_at?: string | undefined;
  /** The same: since when its checks could not finish. */
  readonly unchecked_since?: string | undefined;
}

/** Whether a sign-in that stopped is news to its person, and one they can mend by signing in. */
const isNews = (row: Watched) =>
  row.status === "needs_sign_in" &&
  // An address the server's own settings refuse is nothing a sign-in can mend.
  row.site_blocked !== true &&
  !THEIR_OWN.has(row.because?.key ?? "");

/** What to keep of an account that stopped working, `before` itself when nothing changed. */
export const signedOutNow = (
  row: Watched,
  before: SignedOutTold | undefined,
  now: number
): SignedOutTold | undefined => {
  const recently =
    before?.told_at !== undefined && now - before.told_at < AGAIN;
  if (isNews(row)) {
    return before !== undefined && (before.worked !== true || recently)
      ? before
      : { seen_at: now };
  }
  // Back after a sign-out that might pass: that one was false, and must not keep a later one quiet.
  const wasFalse = before?.may_pass === true && row.status === "connected";
  if (!recently || wasFalse) {
    return undefined;
  }
  return before.worked === true ? before : { ...before, worked: true };
};

/** The same of its end. A signed-out account shows none, which says nothing of the one told. */
export const endNow = (
  row: Watched,
  before: EndTold | undefined,
  now: number
): EndTold | undefined => {
  if (row.status === "needs_sign_in") {
    return before;
  }
  if (row.ends?.soon !== true) {
    return undefined;
  }
  const at = Date.parse(row.ends.at);
  if (before === undefined || Math.abs(before.at - at) >= DAY) {
    return { at, seen_at: now };
  }
  const toldEarlier =
    before.told_at !== undefined && now - before.told_at > 2 * DAY;
  return before.last_day !== true && toldEarlier && at - now < DAY
    ? { at, last_day: true, seen_at: now }
    : before;
};

/**
 * The same of checks that could not finish for `after` milliseconds. It ends with the first check
 * that finishes, whatever that says: from then on they are counted anew.
 */
export const uncheckedNow = (
  { status, unchecked_since: since }: Watched,
  before: UncheckedTold | undefined,
  now: number,
  after: number
): UncheckedTold | undefined => {
  if (since === undefined || status !== "connected") {
    return undefined;
  }
  if (before?.since === since) {
    return before;
  }
  return now - Date.parse(since) >= after ? { seen_at: now, since } : undefined;
};

const noteNow = (
  row: Watched,
  before: Note,
  now: number,
  after: number
): Note => {
  const ends = endNow(row, before.ends, now);
  const signedOut = signedOutNow(row, before.signed_out, now);
  const unchecked = uncheckedNow(row, before.unchecked, now, after);
  if (
    ends === before.ends &&
    signedOut === before.signed_out &&
    unchecked === before.unchecked
  ) {
    return before;
  }
  const note: { -readonly [K in keyof Note]: Note[K] } = {};
  if (ends !== undefined) {
    note.ends = ends;
  }
  if (signedOut !== undefined) {
    note.signed_out = signedOut;
  }
  if (unchecked !== undefined) {
    note.unchecked = unchecked;
  }
  return note;
};

type Topic = keyof Note;

/** The note after an attempt to tell the person of `topic`. */
const attempted = (
  note: Note,
  topic: Topic,
  row: Watched,
  now: number,
  unsure: boolean
): Note => {
  const tried = { told_at: now, unsure };
  const { ends, signed_out: signedOut, unchecked } = note;
  if (topic === "ends") {
    return ends === undefined ? note : { ...note, ends: { ...ends, ...tried } };
  }
  if (topic === "unchecked") {
    return unchecked === undefined
      ? note
      : { ...note, unchecked: { ...unchecked, ...tried } };
  }
  const passing = row.looks_again === true ? { may_pass: true as const } : {};
  return signedOut === undefined
    ? note
    : { ...note, signed_out: { ...signedOut, ...tried, ...passing } };
};

/** The account beside its service; one numbered after its service (Spotify 2) says both already. */
const whoIs = (service: string, name: string | undefined): string => {
  if (name === undefined || name === service) {
    return service;
  }
  return name.startsWith(`${service} `) ? name : `${service} (${name})`;
};

/** One account's line, in the message. */
export const lineFor = (
  { because, by_key, display_name: name, ends }: Watched,
  service: string
): string => {
  const who = whoIs(service, name);
  if (ends === undefined) {
    return `${who} needs you. ${because?.text ?? "Sign in again."}`;
  }
  const day = dayNamed(ends.at);
  if (ends.open_app === true) {
    return `${who} stops around ${day}. Open ${service} on your phone to keep it.`;
  }
  if (ends.final === true) {
    return `${who} ends on ${day}, and so does a new one. ${ends.instead ?? ""}`.trim();
  }
  return `${who} ends ${ends.latest ? "by" : "on"} ${day}. ${by_key === true ? "Paste a new key" : "Sign in again"} before then.`;
};

/**
 * The line of one that could not be checked, which says nothing of whether it still works, nor why:
 * connect does not know whether the site or iii's own browser did not answer.
 */
export const uncheckedLine = (
  { checked_at: at, display_name: name }: Watched,
  service: string
): string => {
  const said =
    at === undefined
      ? "couldn't be checked yet"
      : `hasn't been checked since ${dayNamed(at)}`;
  return `${whoIs(service, name)} ${said}. It may still work. If it doesn't, sign in again.`;
};

/**
 * Whether a website sign-in lasts a day at most. Its end is for the page alone: a message about the
 * next sign-in would follow each one, every day.
 */
const isDaily = (record: AccountRecord | undefined, { at }: typeof Ends.Type) =>
  record?.web_session_at !== undefined &&
  Date.parse(at) - Date.parse(record.began_at ?? record.connected_at) <= DAY;

/** Every account, with why connect's page says it needs its person. */
const watched = Effect.gen(function* watching() {
  const records = new Map(
    (yield* accountsOf()).map((record) => [
      keyOf(record.service, record.account),
      record,
    ])
  );
  return (yield* accountsIncludingSteps()).map((row) => {
    const key = keyOf(row.service, row.account);
    const { reason } = row;
    const because =
      reason === undefined || Schema.is(Schema.String)(reason)
        ? {
            key: records.get(key)?.reason?.id ?? "",
            text: reason ?? "Sign in again.",
          }
        : reason;
    const record = records.get(key);
    const { ends, ...rest } = row;
    const said = {
      ...rest,
      because,
      by_key: record?.secret !== undefined,
      checked_at: record?.web_checked_at,
      looks_again: record?.web_looks_again,
      unchecked_since: record?.web_missed_since,
    };
    const shown: Watched =
      ends === undefined || isDaily(record, ends) ? said : { ...said, ends };
    return { key, row: shown };
  });
});

/** What of an account a message may tell now, the first that is due going out. */
const topicsOf = (row: Watched): readonly Topic[] => {
  if (row.status === "connected") {
    return ["ends", "unchecked"];
  }
  return isNews(row) ? ["signed_out"] : [];
};

/** What a message about it says now, if one goes out. */
const dueNow = (row: Watched, note: Note, now: number): Topic | undefined =>
  topicsOf(row).find((topic) => {
    const about = note[topic];
    if (about === undefined) {
      return false;
    }
    if (about.told_at !== undefined) {
      return about.unsure === true && now - about.told_at >= DAY;
    }
    const waits = row.looks_again === true ? LOOKS_AGAIN : SETTLES;
    return topic !== "signed_out" || now - about.seen_at >= waits;
  });

interface Due {
  readonly key: string;
  readonly note: Note;
  readonly row: Watched;
  readonly topic: Topic;
}

/** What the message is about: one that could not be checked is not said to need its person. */
const titleOf = (due: readonly Due[]): string => {
  const one = due.length === 1;
  if (due.every(({ topic }) => topic === "unchecked")) {
    return one
      ? "A connection couldn't be checked"
      : `${due.length} connections couldn't be checked`;
  }
  if (due.some(({ topic }) => topic === "unchecked")) {
    return `${due.length} connections need a look`;
  }
  return one ? "A connection needs you" : `${due.length} connections need you`;
};

const NOTHING: Note = {};

// Two looks at once (the schedule's and a check a person asked for) would each send a message.
const looks = Semaphore.makeUnsafe(1);
const TELLING = "telling the person about their sign-ins";

/** Look at every account, and tell the person what is new. `nameOf` names a service for them. */
export const tellPerson = Effect.fnUntraced(
  function* tellPerson(nameOf: (service: string) => string) {
    const { tell_person: wanted, tell_unchecked_hours: hours } =
      yield* settings.get;
    if (!wanted) {
      return 0;
    }
    const now = yield* Clock.currentTimeMillis;
    const due: Due[] = [];
    for (const { key, row } of yield* watched) {
      const before = Option.getOrElse(yield* told.get(key), () => NOTHING);
      const note = noteNow(row, before, now, hours * 3_600_000);
      if (note !== before) {
        yield* Struct.keys(note).length === 0
          ? told.remove(key)
          : told.set(key, note);
      }
      const topic = dueNow(row, note, now);
      if (topic !== undefined) {
        due.push({ key, note, row, topic });
      }
    }
    if (due.length === 0) {
      return 0;
    }
    // Until its answer is here, a message may have arrived. The second one is the last.
    const keep = (noteOf: (about: Due) => Note) =>
      Effect.forEach(due, (about) => told.set(about.key, noteOf(about)), {
        discard: true,
      });
    yield* keep(({ note, row, topic }) =>
      attempted(note, topic, row, now, note[topic]?.unsure !== true)
    );
    const [home] = consolesFrom(process.env.CONNECT_CONSOLE_URLS).consoles;
    const link = home === undefined ? {} : { link: connectionsAt(home) };
    const sent = yield* call(
      notifyPerson,
      {
        ...link,
        body: `${due
          .map(({ row, topic }) =>
            topic === "unchecked"
              ? uncheckedLine(row, nameOf(row.service))
              : lineFor(row, nameOf(row.service))
          )
          .join("\n")}\nIn iii: Connections.`,
        title: titleOf(due),
      },
      { timeout: "40 seconds" }
    ).pipe(Effect.result);
    if (Result.isSuccess(sent)) {
      yield* sayOnChange(TELLING, undefined);
      yield* keep(({ note, row, topic }) =>
        attempted(note, topic, row, now, false)
      );
      return due.length;
    }
    const { failure } = sent;
    yield* sayOnChange(
      TELLING,
      failure._tag === "CallFailed" ? failure.code : failure._tag
    );
    if (surelyNotTold(failure)) {
      yield* keep(({ note }) => note);
    }
    return 0;
  },
  Semaphore.withPermits(looks, 1)
);

/**
 * An account is gone or has another name: what its person was told goes, or goes with it. It never
 * fails what it is part of: a note left behind only means one message too few or too many.
 */
export const moveTold = Effect.fnUntraced(
  function* moveTold(service: string, account: string, to?: string) {
    const key = keyOf(service, account);
    const note = yield* told.get(key);
    if (Option.isNone(note)) {
      return;
    }
    if (to !== undefined) {
      yield* told.set(keyOf(service, to), note.value);
    }
    yield* told.remove(key);
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("what its person was told of it was not moved", cause)
  )
);
