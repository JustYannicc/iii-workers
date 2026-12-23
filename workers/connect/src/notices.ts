// Tells the person, through iii's notify worker, what only they can do about their sign-ins: one
// that ends soon, and one that stopped working. Everything new since the last look goes in one
// message, each once: again only when the account worked in between, or on the last day of one told
// about earlier. A message that did not go out is tried at the next look.
import { Clock, Effect, Option, Schema } from "effect";
import { call, saidOnce } from "iii-effect";

import { keyOf } from "./accounts.ts";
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
  /** It worked again since the person was told it was signed out. */
  worked: Schema.optionalKey(Schema.Literal(true)),
});
type Told = typeof Note.Type;
const told = collection("connect.told", Note);

/** An account as the message needs it. */
export interface Watched {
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
    return row.site_blocked === true ? undefined : "signed_out";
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
  { display_name: name, ends }: Watched,
  service: string
): string => {
  const who =
    name === undefined || name === service ? service : `${service} (${name})`;
  if (ends === undefined) {
    return `${who} is signed out. Sign in again.`;
  }
  const day = dayNamed(ends.at);
  if (ends.open_app === true) {
    return `${who} stops around ${day}. Open ${service} on your phone to keep it.`;
  }
  return `${who} ends ${ends.latest ? "by" : "on"} ${day}. Renew it before then.`;
};

/** Look at every account, and tell the person what is new. `nameOf` names a service for them. */
export const tellPerson = Effect.fnUntraced(function* tellPerson(
  nameOf: (service: string) => string
) {
  const { tell_person: wanted } = yield* settings.get;
  if (!wanted) {
    return 0;
  }
  const now = yield* Clock.currentTimeMillis;
  const rows = yield* accountsIncludingSteps();
  const due: {
    readonly key: string;
    readonly note: Told;
    readonly row: Watched;
  }[] = [];
  for (const row of rows) {
    const key = keyOf(row.service, row.account);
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
      const settled =
        about !== undefined &&
        (about !== "signed_out" || now - note.seen_at >= SETTLES);
      if (note.told_at === undefined && settled) {
        due.push({ key, note, row });
      }
    }
  }
  if (due.length === 0) {
    return 0;
  }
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
    { timeout: "20 seconds" }
  ).pipe(saidOnce("telling the person about their sign-ins", { say: "kind" }));
  if (Option.isNone(sent)) {
    return 0;
  }
  yield* Effect.forEach(
    due,
    ({ key, note }) => told.set(key, { ...note, told_at: now }),
    { discard: true }
  );
  return due.length;
});
