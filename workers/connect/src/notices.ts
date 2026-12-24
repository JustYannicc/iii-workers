// Tells the person, through iii's notify worker, what only they can do about their sign-ins: one
// that ends soon, and one that stopped working. Everything new since the last look goes in one
// message, each once: again only when the account worked in between, or on the last day of one told
// about earlier. An attempt is written down before it is made: one that surely reached nobody is made
// again at the next look, one that may have arrived once more a day later, and then no more.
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
});
type EndTold = typeof EndNote.Type;
type SignedOutTold = typeof SignedOutNote.Type;
/** Kept apart, so an account that drops for a moment is not told of its end again. */
const Notes = Schema.Struct({
  ends: Schema.optionalKey(EndNote),
  signed_out: Schema.optionalKey(SignedOutNote),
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
  readonly service: string;
  readonly site_blocked?: true | undefined;
  readonly status: "connected" | "needs_sign_in";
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
  if (!recently) {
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

const noteNow = (row: Watched, before: Note, now: number): Note => {
  const ends = endNow(row, before.ends, now);
  const signedOut = signedOutNow(row, before.signed_out, now);
  if (ends === before.ends && signedOut === before.signed_out) {
    return before;
  }
  const note: { -readonly [K in keyof Note]: Note[K] } = {};
  if (ends !== undefined) {
    note.ends = ends;
  }
  if (signedOut !== undefined) {
    note.signed_out = signedOut;
  }
  return note;
};

/** The note after an attempt to tell what the account's state now is about. */
const attempted = (
  note: Note,
  { status }: Watched,
  now: number,
  unsure: boolean
): Note => {
  const tried = { told_at: now, unsure };
  if (status === "connected") {
    return note.ends === undefined
      ? note
      : { ...note, ends: { ...note.ends, ...tried } };
  }
  return note.signed_out === undefined
    ? note
    : { ...note, signed_out: { ...note.signed_out, ...tried } };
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
    const said = { ...rest, because, by_key: record?.secret !== undefined };
    const shown: Watched =
      ends === undefined || isDaily(record, ends) ? said : { ...said, ends };
    return { key, row: shown };
  });
});

/** What of an account a message would tell now, if anything. */
const aboutNow = (row: Watched, note: Note) => {
  if (row.status === "connected") {
    return note.ends;
  }
  return isNews(row) ? note.signed_out : undefined;
};

/** Whether a message about it goes out now. */
const isDue = (row: Watched, note: Note, now: number) => {
  const about = aboutNow(row, note);
  if (about === undefined) {
    return false;
  }
  if (about.told_at !== undefined) {
    return about.unsure === true && now - about.told_at >= DAY;
  }
  return row.status === "connected" || now - about.seen_at >= SETTLES;
};

const NOTHING: Note = {};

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
      readonly note: Note;
      readonly row: Watched;
    }[] = [];
    for (const { key, row } of yield* watched) {
      const before = Option.getOrElse(yield* told.get(key), () => NOTHING);
      const note = noteNow(row, before, now);
      if (note !== before) {
        yield* Struct.keys(note).length === 0
          ? told.remove(key)
          : told.set(key, note);
      }
      if (isDue(row, note, now)) {
        due.push({ key, note, row });
      }
    }
    if (due.length === 0) {
      return 0;
    }
    // Until its answer is here, a message may have arrived. The second one is the last.
    const keep = (noteOf: (note: Note, row: Watched) => Note) =>
      Effect.forEach(
        due,
        ({ key, note, row }) => told.set(key, noteOf(note, row)),
        { discard: true }
      );
    yield* keep((note, row) =>
      attempted(note, row, now, aboutNow(row, note)?.unsure !== true)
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
      yield* keep((note, row) => attempted(note, row, now, false));
      return due.length;
    }
    const { failure } = sent;
    yield* sayOnChange(
      TELLING,
      failure._tag === "CallFailed" ? failure.code : failure._tag
    );
    if (surelyNotTold(failure)) {
      yield* keep((note) => note);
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
