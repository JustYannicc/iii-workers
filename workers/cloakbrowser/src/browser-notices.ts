// What the person hears of a browser that does not stay up to date by itself: that it is in use on
// an old build for a week, that a new build does not start, or that nobody could say for a week which
// one it runs or which is the newest. Each goes to their device through the notify worker, never
// with what the browser shows, and is taken back once it is over.
import { Clock, Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import {
  deviceTakesNotices,
  noticeToDevice,
  takingBack,
} from "iii-effect-adapters/device-notice";

const WEEK_MS = 7 * 24 * 3_600_000;

const Told = Schema.Struct({
  /** What it was about: a further one about the same is a reminder. */
  about: Schema.String,
  at: Schema.Finite,
  /** The notice's own id, by which it is taken back. */
  id: Schema.String,
  times: Schema.Int,
});
const Notices = Schema.fromJsonString(
  Schema.Struct({
    /** Since when nobody can say which build runs, or which is the newest. */
    unsure_since: Schema.optionalKey(Schema.Finite),
    told: Schema.Struct({
      held_back: Schema.optionalKey(Told),
      restart: Schema.optionalKey(Told),
      unsure: Schema.optionalKey(Told),
    }),
  })
);
type Kept = typeof Notices.Type;
type Kind = keyof Kept["told"];
const decode = Schema.decodeUnknownOption(Notices);
const encode = Schema.encodeSync(Notices);
const keyOf = (tag: string) => `notices/${tag}`;

export interface Seen {
  /** The newest build, when it did not start. */
  readonly heldBack: string | undefined;
  /** Whether it starts anew just now: the next look says on what. */
  readonly isRenewed: boolean;
  /** The newest build that may start, and since when one newer than `running` is out. */
  readonly newer:
    | { readonly since: string; readonly version: string }
    | undefined;
  /** Whether CloakHQ said which build is the newest; nothing when it was not asked this time. */
  readonly newestSaid: boolean | undefined;
  /** The version the browser runs; nothing when nobody says. */
  readonly running: string | undefined;
}

interface Notice {
  readonly about: string;
  readonly body: string;
  /** Said again after this long while it goes on. */
  readonly again?: number;
  readonly title: string;
}

/** What is to be said now: a notice, nothing any more, or `as_is` where this look cannot tell. */
type Due = Notice | "as_is" | "over";

const restart = ({ isRenewed, newer, running }: Seen, now: number): Due => {
  if (running === undefined || isRenewed) {
    return "as_is";
  }
  return newer === undefined || now - Date.parse(newer.since) < WEEK_MS
    ? "over"
    : {
        about: running,
        again: WEEK_MS,
        body: `It still runs version ${running}, and a newer one, ${newer.version}, is out for a week or longer. It updates by itself once nobody uses it: close its tabs for a few minutes.`,
        title: "iii's browser needs a restart for an update",
      };
};

const heldBack = ({ heldBack: version }: Seen): Due =>
  version === undefined
    ? "over"
    : {
        about: version,
        body: `Version ${version} of iii's browser doesn't start here, so iii goes on with the last one that did. It tries the new one again by itself.`,
        title: "The newer browser doesn't start, the old one stays",
      };

const unsure = (since: number | undefined, now: number): Due => {
  if (since === undefined) {
    return "over";
  }
  return now - since < WEEK_MS
    ? "as_is"
    : {
        about: String(since),
        body: "For a week, nobody could say which version it runs or which one is the newest. CloakBrowser's row on Connections may say why.",
        title: "iii can't tell whether its browser is up to date",
      };
};

/** Since when it is unsure, after this look. One that could not tell leaves it as it was. */
const unsureSince = (
  { newestSaid, running }: Seen,
  before: number | undefined,
  now: number
) => {
  if (running === undefined || newestSaid === false) {
    // A time ahead of now was noted while the clock was wrong.
    return Math.min(before ?? now, now);
  }
  return newestSaid === true ? undefined : before;
};

/** Brings what the person was told of one thing up to date; what is kept of it from now on. */
const bring = (
  tag: string,
  kind: Kind,
  due: Due,
  told: Kept["told"][Kind],
  now: number
) =>
  Effect.gen(function* bringing() {
    if (due === "as_is") {
      return told;
    }
    const isSame = due !== "over" && told?.about === due.about;
    // One that could not be taken back is asked for again at the next look.
    if (told !== undefined && !isSame && !(yield* takingBack()(told.id))) {
      return told;
    }
    if (due === "over") {
      return;
    }
    const before = isSame ? told : undefined;
    const waits =
      before !== undefined &&
      (due.again === undefined || now - before.at < due.again);
    if (waits || !(yield* deviceTakesNotices)) {
      return before;
    }
    const { about, body, title } = due;
    const times = (before?.times ?? 0) + 1;
    // The same until it was taken, so one whose answer was lost is not sent twice.
    const id = `browser/${tag}/${kind}/${about}/${times}`;
    const isTaken = yield* noticeToDevice({
      body,
      deliveryId: id,
      title,
      urgency: "normal",
    });
    if (!isTaken) {
      return before;
    }
    if (before !== undefined) {
      // The reminder stands in its place.
      yield* takingBack()(before.id);
    }
    return { about, at: now, id, times };
  });

/** After each look at the browser of one platform. Answers with what stands told. */
export const tellPerson = (tag: string, seen: Seen) =>
  Effect.gen(function* telling() {
    const kv = yield* KeyValueStore.KeyValueStore;
    const raw = yield* kv.get(keyOf(tag));
    const kept = Option.getOrElse(
      Option.flatMap(Option.fromUndefinedOr(raw), decode),
      (): Kept => ({ told: {} })
    );
    const now = yield* Clock.currentTimeMillis;
    const since = unsureSince(seen, kept.unsure_since, now);
    const due: Record<Kind, Due> = {
      held_back: heldBack(seen),
      restart: restart(seen, now),
      unsure: unsure(since, now),
    };
    const told: { -readonly [K in Kind]?: typeof Told.Type } = {};
    for (const kind of ["held_back", "restart", "unsure"] as const) {
      const one = yield* bring(tag, kind, due[kind], kept.told[kind], now);
      if (one !== undefined) {
        told[kind] = one;
      }
    }
    const next = encode(
      since === undefined ? { told } : { told, unsure_since: since }
    );
    if (next !== raw) {
      yield* kv.set(keyOf(tag), next);
    }
    return Object.keys(told);
  });
