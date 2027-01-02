// Tells the person, through iii's notify worker, what only they can do about their sign-ins: one
// that ends soon, one that stopped working, a website's that could not be checked for long, and one its
// service takes while iii's own worker for it doesn't use it (declared-in-use.ts). Each
// account and reason has a notice of its own, told once: again only when the account worked in
// between, or on the last day of one told about earlier, and taken back once it is over. An attempt
// is written down before it is made: one that surely reached nobody is made again at the next look,
// or hours later where there is nobody to tell. One without an answer goes again each day under the
// id it had, by which notify knows it. One that notify cannot say has arrived goes once more a day
// later as a new one, and then no more.
import { randomUUID } from "node:crypto";

import {
  Clock,
  Effect,
  Option,
  Result,
  Schema,
  Semaphore,
  Struct,
} from "effect";
import type { Types } from "effect";
import { call, sayOnChange } from "iii-effect";

import {
  accountsOf,
  calledOf,
  keyOf,
  sameAccount,
  storedAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { keptWayOf } from "./agents-way.ts";
import { agentsSuiteOf } from "./apart.ts";
import { notifyPerson } from "./callees.ts";
import { connectionsAt, consolesFrom } from "./consoles.ts";
import type { Ends } from "./contracts.ts";
import { usesNow } from "./declared-in-use.ts";
import type { UseSaid } from "./declared-in-use.ts";
import { dayNamed } from "./ends.ts";
import { noticesOver } from "./notices-over.ts";
import {
  isUnsure,
  isWithNotify,
  mayGoAgain,
  nobodyToTell,
} from "./nowhere-to-tell.ts";
import type { NotTold } from "./nowhere-to-tell.ts";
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
/** Where there was nobody to tell, ten minutes later there is nobody either. */
const NOBODY = 6 * 60 * MINUTE;

const attempt = {
  /** When this was first seen (epoch ms). */
  seen_at: Schema.Finite,
  /** When the person was told (epoch ms); none while it settles or the message did not go out. */
  told_at: Schema.optionalKey(Schema.Finite),
  /** Whether that message arrived is not known. */
  unsure: Schema.optionalKey(Schema.Boolean),
  /** The id its notice goes out under, written down before it does: to try it again and take it back by. */
  notice: Schema.optionalKey(Schema.String),
  /** No answer has come to that one. */
  unanswered: Schema.optionalKey(Schema.Boolean),
  /** notify could not say of an earlier one whether it arrived. */
  doubted: Schema.optionalKey(Schema.Literal(true)),
  /** When there was nobody to tell (epoch ms). */
  nobody_at: Schema.optionalKey(Schema.Finite),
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
/** What was told of an account its worker does not use. */
const UnusedNote = Schema.Struct(attempt);
type EndTold = typeof EndNote.Type;
type UnusedTold = typeof UnusedNote.Type;
type UncheckedTold = typeof UncheckedNote.Type;
type SignedOutTold = typeof SignedOutNote.Type;
/** Kept apart, so an account that drops for a moment is not told of its end again. */
const BackNote = Schema.Struct({
  ...attempt,
  account_id: Schema.String,
  at: Schema.String,
});
const Notes = Schema.Struct({
  back: Schema.optionalKey(BackNote),
  ends: Schema.optionalKey(EndNote),
  signed_out: Schema.optionalKey(SignedOutNote),
  // An older connect ignores it, and drops it when it writes the note back.
  unchecked: Schema.optionalKey(UncheckedNote),
  // The same.
  unused: Schema.optionalKey(UnusedNote),
});
type Note = typeof Notes.Type;
const told = collection("connect.told", Notes);
/**
 * Apart from the accounts' notes, so that nothing an account does meanwhile (removed, added again,
 * renamed) can lose one or be held up.
 */
const over = noticesOver("connect.told-over", "a notice about a sign-in");

/**
 * Why an account needs its person right after something they did on the page themselves, which
 * told them there: a sign-in left open, interrupted or not confirmed, a removal or a sign-out
 * that did not go through.
 */
const THEIR_OWN: ReadonlySet<string> = new Set([
  "functions.not-removed",
  "steps.sign-out-unanswered",
  "steps.wrong-person",
  "steps.wrong-person-unanswered",
  "web-accounts.reason.never-signed-in",
  "web-accounts.reason.not-confirmed",
  "web-accounts.reason.sign-in-incomplete",
  "web-accounts.reason.sign-in-interrupted",
]);

/** An account as the message needs it. */
export interface Watched {
  readonly back?:
    | {
        readonly account_id: string;
        readonly at: string | null | undefined;
        readonly label: string;
      }
    | undefined;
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
  /** Whether the worker its copy is for uses it; none for an account no worker is asked about. */
  readonly use?: Pick<UseSaid, "isConfirmed" | "state"> | undefined;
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
  if (row.status !== "connected") {
    // Still broken, though only the page says why: what was told stands.
    return before?.told_at === undefined ? undefined : before;
  }
  // Back after a sign-out that might pass: that one was false, and must not keep a later one quiet.
  if (!recently || before.may_pass === true) {
    return undefined;
  }
  if (before.worked === true && before.notice === undefined) {
    return before;
  }
  // It works, so its notice is over; that it was told stays.
  const { notice: _over, ...rest } = before;
  return { ...rest, worked: true };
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

/**
 * The same of an account its worker does not use. It is over once the worker does, or is not asked any
 * more, or the account is signed out, which has a notice of its own. While the worker does not say it
 * again, what was told stands, and what was not told yet is seen anew: two looks in a row have to say it.
 */
export const unusedNow = (
  { status, use }: Watched,
  before: UnusedTold | undefined,
  now: number
): UnusedTold | undefined => {
  if (use === undefined || use.state === "used" || status !== "connected") {
    return undefined;
  }
  if (use.isConfirmed) {
    return before ?? { seen_at: now };
  }
  return before?.told_at === undefined && before?.notice === undefined
    ? undefined
    : before;
};

/** Keep trying an outstanding notice even if the person has seen the entry meanwhile. */
const backNow = ({ back }: Watched, before: Note["back"], now: number) => {
  if (back === undefined) {
    return;
  }
  const same = before?.account_id === back.account_id ? before : undefined;
  if (back.at === null) {
    return same;
  }
  if (back.at === undefined) {
    return same?.told_at === undefined || same.unsure === true
      ? same
      : undefined;
  }
  return same?.at === back.at
    ? same
    : { account_id: back.account_id, at: back.at, seen_at: now };
};

const noteNow = (
  row: Watched,
  before: Note,
  now: number,
  after: number
): Note => {
  const back = backNow(row, before.back, now);
  const ends = endNow(row, before.ends, now);
  const signedOut = signedOutNow(row, before.signed_out, now);
  const unchecked = uncheckedNow(row, before.unchecked, now, after);
  const unused = unusedNow(row, before.unused, now);
  if (
    back === before.back &&
    ends === before.ends &&
    signedOut === before.signed_out &&
    unchecked === before.unchecked &&
    unused === before.unused
  ) {
    return before;
  }
  const note: { -readonly [K in keyof Note]: Note[K] } = {};
  if (back !== undefined) {
    note.back = back;
  }
  if (ends !== undefined) {
    note.ends = ends;
  }
  if (signedOut !== undefined) {
    note.signed_out = signedOut;
  }
  if (unchecked !== undefined) {
    note.unchecked = unchecked;
  }
  if (unused !== undefined) {
    note.unused = unused;
  }
  return note;
};

type Topic = "back" | "ends" | "signed_out" | "unchecked" | "unused";

const withAbout = (
  note: Note,
  topic: Topic,
  change: Partial<SignedOutTold>
): Note =>
  note[topic] === undefined
    ? note
    : { ...note, [topic]: { ...note[topic], ...change } };

const TOPICS = ["back", "ends", "signed_out", "unchecked", "unused"] as const;

/** The notices that told of what is no longer so. */
const overNow = (before: Note, after: Note): readonly string[] =>
  TOPICS.flatMap((topic) => {
    const notice = before[topic]?.notice;
    return notice === undefined || notice === after[topic]?.notice
      ? []
      : [notice];
  });

/** What was told, as if it had not been where its notice still stands: the notice goes. */
const untold = <A extends Partial<SignedOutTold>>(about: A) => {
  if (about.notice === undefined) {
    return about;
  }
  const {
    doubted: _doubted,
    may_pass: _passing,
    notice: _notice,
    told_at: _told,
    unanswered: _unanswered,
    unsure: _unsure,
    ...kept
  } = about;
  return kept;
};

/** The note with what was told untold wherever `goes` says that its notice goes. */
const untoldWhere = (
  note: Note,
  goes: (about: Partial<SignedOutTold>) => boolean
): Note => {
  const { back, ends, signed_out, unchecked, unused } = note;
  const next: Types.Mutable<Note> = { ...note };
  if (back !== undefined && goes(back)) {
    next.back = untold(back);
  }
  if (ends !== undefined && goes(ends)) {
    next.ends = untold(ends);
  }
  if (signed_out !== undefined && goes(signed_out)) {
    next.signed_out = untold(signed_out);
  }
  if (unchecked !== undefined && goes(unchecked)) {
    next.unchecked = untold(unchecked);
  }
  if (unused !== undefined && goes(unused)) {
    next.unused = untold(unused);
  }
  return next;
};

/** The note of a person who wants no notices: one that is wanted again is told of what is broken. */
const withoutNotices = (note: Note): Note => untoldWhere(note, () => true);

/** A stop before the note was saved left it saying that a notice stands which is to be taken back. */
const withoutTaken = (note: Note, taken: ReadonlySet<string>): Note => {
  const isTaken = ({ notice }: { readonly notice?: string }) =>
    notice !== undefined && taken.has(notice);
  return TOPICS.some((topic) => isTaken(note[topic] ?? {}))
    ? untoldWhere(note, isTaken)
    : note;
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
  { because, by_key, display_name: name, ends, status }: Watched,
  service: string
): string => {
  const who = whoIs(service, name);
  // Why it ends is worth more than one more sign-in: Connections has the page that stops it.
  const cause =
    ends?.for_good === undefined
      ? ""
      : ` ${ends.for_good.because}. Connections shows how to stop that for good.`;
  if (ends === undefined || status === "needs_sign_in") {
    return `${who} needs you. ${because?.text ?? "Sign in again."}${cause}`;
  }
  const day = dayNamed(ends.at);
  if (ends.open_app === true) {
    return `${who} stops around ${day}. Open ${service} on your phone to keep it.`;
  }
  if (ends.final === true) {
    return `${who} ends on ${day}, and so does a new one. ${ends.instead ?? ""}`.trim();
  }
  return `${who} ends ${ends.latest ? "by" : "on"} ${day}. ${by_key === true ? "Paste a new key" : "Sign in again"} before then.${cause}`;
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

/** The line of one its worker does not use: no sign-in of the person's mends that. */
export const unusedLine = (
  { by_key: byKey, display_name: name }: Watched,
  service: string
): string =>
  `${whoIs(service, name)} isn't used. ${service} accepts this ${byKey === true ? "key" : "sign-in"}, but iii's own ${service} doesn't use it. ${byKey === true ? "Another key" : "Signing in again"} won't change that: whoever runs this server needs to correct its setup.`;

/**
 * Whether a website sign-in lasts a day at most. Its end is for the page alone: a message about the
 * next sign-in would follow each one, every day.
 */
const isDaily = (record: AccountRecord | undefined, { at }: typeof Ends.Type) =>
  record?.web_session_at !== undefined &&
  Date.parse(at) - Date.parse(record.began_at ?? record.connected_at) <= DAY;

const backOf = Effect.fnUntraced(function* backOf(
  record: AccountRecord | undefined
) {
  if (
    record?.account_id === undefined ||
    agentsSuiteOf(record.service) === undefined
  ) {
    return;
  }
  const kept = yield* keptWayOf(record).pipe(Effect.option);
  return {
    account_id: record.account_id,
    at: Option.isNone(kept) ? null : kept.value?.went_back?.at(-1)?.at,
    label: calledOf(record),
  };
});

/** Every account, with why connect's page says it needs its person. */
const watched = Effect.gen(function* watching() {
  const records = new Map(
    (yield* accountsOf()).map((record) => [
      keyOf(record.service, record.account),
      record,
    ])
  );
  return yield* Effect.all(
    (yield* accountsIncludingSteps()).map((row) =>
      Effect.gen(function* watchAccount() {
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
          back: yield* backOf(record),
          because,
          by_key: record?.secret !== undefined,
          checked_at: record?.web_checked_at,
          looks_again: record?.web_looks_again,
          unchecked_since: record?.web_missed_since,
        };
        const shown: Watched =
          ends === undefined || isDaily(record, ends)
            ? said
            : { ...said, ends };
        return { key, row: shown };
      })
    )
  );
});

/** What of an account a message may tell now, the first that is due going out. */
const topicsOf = (row: Watched): readonly Topic[] => {
  if (row.status === "connected") {
    return row.use?.isConfirmed === true
      ? ["unused", "ends", "unchecked"]
      : ["ends", "unchecked"];
  }
  return isNews(row) ? ["signed_out"] : [];
};

/** What a message about it says now, if one goes out. */
const dueNow = (row: Watched, note: Note, now: number): Topic | undefined =>
  (["back", ...topicsOf(row)] as const).find((topic) => {
    const about = note[topic];
    if (about === undefined) {
      return false;
    }
    if (about.nobody_at !== undefined && now - about.nobody_at < NOBODY) {
      return false;
    }
    if (about.told_at !== undefined) {
      return about.unsure === true && now - about.told_at >= DAY;
    }
    if (topic === "unused") {
      // Only the second look in a row: whoever changes the settings just now is not told of it.
      return now - about.seen_at >= SETTLES;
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

/** What to do about it, for a locked screen: nothing that says whose account it is. */
const toDo = ({ row, topic }: Due, service: string): string => {
  const { by_key: byKey, ends } = row;
  if (topic === "unchecked") {
    return "It may still work. If it doesn't, sign in again in iii, under Connections.";
  }
  if (topic === "unused") {
    return `The ${byKey === true ? "key" : "sign-in"} works, but iii doesn't use it. Open Connections in iii to see why.`;
  }
  const again = byKey === true ? "Paste a new key" : "Sign in again";
  if (topic === "signed_out" || ends === undefined) {
    return `It stopped working. ${again} in iii, under Connections.`;
  }
  const day = dayNamed(ends.at);
  if (ends.open_app === true) {
    return `It stops around ${day}. Open ${service} on your phone to keep it.`;
  }
  if (ends.final === true) {
    return `It ends on ${day}, and so does a new one. Open Connections in iii to see what to do.`;
  }
  return `It ends ${ends.latest ? "by" : "on"} ${day}. ${again} before then in iii, under Connections.`;
};

/** The notice about one account and one reason. Which account it is stays in iii. */
const noticeOf = (due: Due, service: string) => {
  const { row, topic } = due;
  if (topic === "back") {
    return {
      body: "Agents may use the API more than before. Review this change in Connections.",
      details: `Agents may use the API more than before for ${whoIs(service, row.back?.label)}.`,
      title: `How agents use ${service} changed`,
    };
  }
  const body = toDo(due, service);
  if (topic === "unchecked") {
    return {
      body,
      details: uncheckedLine(row, service),
      title: `${service} couldn't be checked`,
    };
  }
  if (topic === "unused") {
    return {
      body,
      details: unusedLine(row, service),
      title: `${service} isn't used`,
    };
  }
  return {
    body,
    details: lineFor(row, service),
    title: `${service} needs you`,
  };
};

const NOTHING: Note = {};

// Two looks at once (the schedule's and a check a person asked for) would each send a message.
const looks = Semaphore.makeUnsafe(1);
const TELLING = "telling the person about their sign-ins";
const codeOf = (failure: typeof NotTold.Type) =>
  failure._tag === "CallFailed" ? failure.code : failure._tag;

/** Tells of one, and says whether to go on with the next: told, notify's to finish, or removed. */
const tellOne = Effect.fnUntraced(function* tellOne(
  due: Due,
  service: string,
  now: number
) {
  const { key, note, row, topic } = due;
  const about = note[topic];
  // The one that had no answer goes again as itself: had it arrived, notify sends nothing.
  const same = about?.unanswered === true ? about.notice : undefined;
  // A new one is like no other, so that none already taken back can come again.
  const deliveryId = same ?? randomUUID();
  const passing =
    topic === "signed_out" && row.looks_again === true
      ? { may_pass: true as const }
      : {};
  /** Over the note that is there, and never one of its own: whether the account still has one. */
  const keep = (change: Partial<SignedOutTold>) =>
    told
      .modify(key, () => Option.some(withAbout(note, topic, change)))
      .pipe(Effect.map(Option.isSome));
  const tried = { notice: deliveryId, told_at: now, ...passing };
  if (same === undefined && about?.notice !== undefined) {
    // The second one takes the place of the first, which may be on the device.
    yield* over.add([about.notice]);
  }
  if (!(yield* keep({ ...tried, unanswered: true, unsure: true }))) {
    // Removed since this look began.
    return true;
  }
  const [home] = consolesFrom(process.env.CONNECT_CONSOLE_URLS).consoles;
  const link = home === undefined ? {} : { link: connectionsAt(home) };
  const sent = yield* call(
    notifyPerson,
    { ...link, ...noticeOf(due, service), deliveryId },
    { timeout: "40 seconds" }
  ).pipe(Effect.result);
  const isDone = Result.isSuccess(sent) || isWithNotify(sent.failure);
  const after = (): Partial<SignedOutTold> => {
    if (Result.isSuccess(sent) || isWithNotify(sent.failure)) {
      return { ...tried, unanswered: false, unsure: false };
    }
    const { failure } = sent;
    if (isUnsure(failure)) {
      return {
        ...tried,
        doubted: true,
        unanswered: false,
        unsure: about?.doubted !== true,
      };
    }
    if (mayGoAgain(failure)) {
      // As it was before, but for the id: it may stand all the same.
      return {
        notice: deliveryId,
        unanswered: true,
        ...(nobodyToTell(failure) && { nobody_at: now }),
      };
    }
    return { ...tried, unanswered: true, unsure: true };
  };
  if (!(yield* keep(after()))) {
    // Removed while it was on its way: what it told of is over.
    yield* over.add([deliveryId]);
  }
  yield* sayOnChange(TELLING, isDone ? undefined : codeOf(sent.failure));
  return isDone;
});

/** Try this account now. The usual check picks up an interrupted or failed attempt. */
export const tellWentBack = Effect.fnUntraced(
  function* tellWentBack(record: AccountRecord, service: string, at: string) {
    if (!(yield* settings.get).tell_person) {
      return;
    }
    const current = yield* storedAccount(record);
    if (
      Option.isNone(current) ||
      !sameAccount(current.value, record) ||
      current.value.account_id === undefined
    ) {
      return;
    }
    const row: Watched = {
      back: {
        account_id: current.value.account_id,
        at,
        label: calledOf(current.value),
      },
      service: record.service,
      status: record.status,
    };
    const key = keyOf(record.service, record.account);
    const before = Option.getOrElse(yield* told.get(key), () => NOTHING);
    const now = yield* Clock.currentTimeMillis;
    const back = backNow(row, before.back, now);
    if (
      back === undefined ||
      (before.back !== undefined && before.back.at >= at)
    ) {
      return;
    }
    const note = { ...before, back };
    yield* over.add(overNow(before, note));
    yield* told.set(key, note);
    yield* tellOne({ key, note, row, topic: "back" }, service, now);
  },
  Semaphore.withPermits(looks, 1),
  Effect.catchCause(() =>
    Effect.logWarning("The change of sign-in is still to be told.")
  )
);

/** The person wants no notices any more: those that stand go. */
const wantsNone = Effect.gen(function* takingAllBack() {
  for (const { key } of yield* watched) {
    const note = Option.getOrElse(yield* told.get(key), () => NOTHING);
    const standing = overNow(note, NOTHING);
    if (standing.length > 0) {
      yield* over.add(standing);
      yield* told.modify(key, (stored) => Option.some(withoutNotices(stored)));
    }
  }
});

/** Look at every account, and tell the person what is new. `nameOf` names a service for them. */
export const tellPerson = Effect.fnUntraced(
  function* tellPerson(nameOf: (service: string) => string) {
    const { tell_person: wanted, tell_unchecked_hours: hours } =
      yield* settings.get;
    if (!wanted) {
      yield* wantsNone;
      yield* over.takeAllBack;
      return 0;
    }
    const now = yield* Clock.currentTimeMillis;
    const due: Due[] = [];
    const taken = yield* over.ids;
    const rows = yield* watched;
    const uses = yield* usesNow(yield* accountsIncludingSteps());
    for (const { key, row: listed } of rows) {
      const row = { ...listed, use: uses.get(key) };
      const stored = Option.getOrElse(yield* told.get(key), () => NOTHING);
      const before = withoutTaken(stored, taken);
      const note = noteNow(row, before, now, hours * 3_600_000);
      if (note !== stored) {
        yield* over.add(overNow(before, note));
        yield* Struct.keys(note).length === 0
          ? told.remove(key)
          : told.set(key, note);
      }
      const topic = dueNow(row, note, now);
      if (topic !== undefined) {
        due.push({ key, note, row, topic });
      }
    }
    let count = 0;
    for (const each of due) {
      if (!(yield* tellOne(each, nameOf(each.row.service), now))) {
        // The others would fare no better now: the next look goes on with them.
        break;
      }
      count += 1;
    }
    yield* over.takeAllBack;
    return count;
  },
  Semaphore.withPermits(looks, 1)
);

/**
 * An account is gone: what its person was told of it goes too. It never fails what it is part of: a
 * note left behind only means one message too few or too many. A rename changes nothing here, since
 * notes are kept by the stored name.
 */
export const forgetTold = Effect.fnUntraced(
  function* forgetTold(service: string, account: string) {
    const key = keyOf(service, account);
    const note = yield* told.get(key);
    if (Option.isNone(note)) {
      return;
    }
    const standing = overNow(note.value, NOTHING);
    yield* over.add(standing);
    yield* told.remove(key);
    yield* over.takeBack(standing);
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("what its person was told of it was not forgotten", cause)
  )
);
