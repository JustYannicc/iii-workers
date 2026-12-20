import { Schema } from "effect";

import { Namespace } from "./namespace.ts";

const natural = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const rate = Schema.Finite.check(Schema.isGreaterThan(0));
const digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));
const name = Schema.NonEmptyString;

export const Edition = Schema.Struct({
  account: Schema.NullOr(name),
  service: Namespace,
  sha256: digest,
  source_id: name,
});

export const PlaybackTarget = Schema.Struct({
  id: name,
  kind: Schema.Literals(["device", "web", "speaker"]),
  room: Schema.NullOr(name),
});

// The buffer has its own bytes. Both boundaries are on the edition's timeline.
export const StreamBuffer = Schema.Struct({
  end_ms: natural,
  origin_ms: natural,
  sha256: digest,
}).check(Schema.makeFilter((value) => value.origin_ms < value.end_ms));

const identity = {
  edition: Edition,
  session_id: name,
};

const initial = {
  ...identity,
  at_ms: natural,
  origin: name,
  position_ms: natural,
  rate,
  target: PlaybackTarget,
};

export const PlaybackSession = Schema.Struct({
  ...initial,
  buffer: Schema.NullOr(StreamBuffer),
  playing: Schema.Boolean,
  revision: natural,
});

// These are observations of completed actions, never requests to operate a target.
// A new controller reads the current session without submitting a playback event.
const change = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["play", "pause", "seek"]) }),
  Schema.Struct({ kind: Schema.Literal("rate"), rate }),
  Schema.Struct({
    destination: PlaybackTarget,
    kind: Schema.Literals(["transfer", "start"]),
  }),
  Schema.Struct({
    buffer: Schema.NullOr(StreamBuffer),
    kind: Schema.Literal("progress"),
  }),
]);

export const PlaybackEvent = Schema.Struct({
  ...identity,
  at_ms: natural,
  base_revision: natural,
  change,
  controller: name,
  event_id: name,
  position_ms: natural,
  target: PlaybackTarget,
});

type Session = typeof PlaybackSession.Type;
type Event = typeof PlaybackEvent.Type;
type Outcome =
  | {
      readonly state: "accepted";
      readonly current: Session;
      readonly event: Event;
    }
  | {
      readonly state: "retain";
      readonly current: Session;
      readonly local: Event;
    }
  | { readonly state: "invalid" };

const strict = { onExcessProperty: "error" } as const;
const startOf = Schema.decodeUnknownOption(Schema.Struct(initial), strict);
const sessionOf = Schema.decodeUnknownOption(PlaybackSession, strict);
const eventOf = Schema.decodeUnknownOption(PlaybackEvent, strict);

const sameEdition = (a: typeof Edition.Type, b: typeof Edition.Type) =>
  a.service === b.service &&
  a.account === b.account &&
  a.source_id === b.source_id &&
  a.sha256 === b.sha256;

const sameTarget = (
  a: typeof PlaybackTarget.Type,
  b: typeof PlaybackTarget.Type
) => a.kind === b.kind && a.id === b.id && a.room === b.room;

/** The first confirmed start of a new play. A move within it is an event instead. */
export const beginSession = (first: Schema.Json): Session | null => {
  const start = startOf(first);
  return start._tag === "Some"
    ? { ...start.value, buffer: null, playing: true, revision: 0 }
    : null;
};

/** A controller opening the session is a read, even if it can also play audio. */
export const openSession = (snapshot: Schema.Json) => sessionOf(snapshot);

const changed = (
  current: Session,
  action: Event["change"]
): Partial<Session> => {
  switch (action.kind) {
    case "start":
    case "transfer": {
      return {
        buffer: null,
        playing: action.kind === "start" || current.playing,
        target: action.destination,
      };
    }
    case "play":
    case "pause": {
      return { playing: action.kind === "play" };
    }
    case "rate": {
      return { rate: action.rate };
    }
    case "seek": {
      return { buffer: null };
    }
    case "progress": {
      return { buffer: action.buffer };
    }
    default: {
      return {};
    }
  }
};

/** A revision orders writes even when a seek moves backwards or another clock is ahead. */
export const applyEvent = (
  snapshot: Schema.Json,
  observation: Schema.Json
): Outcome => {
  const prior = sessionOf(snapshot);
  const fact = eventOf(observation);
  if (prior._tag === "None" || fact._tag === "None") {
    return { state: "invalid" };
  }
  const current = prior.value;
  const event = fact.value;
  if (
    event.session_id !== current.session_id ||
    !sameEdition(current.edition, event.edition) ||
    !sameTarget(current.target, event.target) ||
    event.base_revision !== current.revision ||
    event.at_ms < current.at_ms ||
    !Number.isSafeInteger(current.revision + 1)
  ) {
    return { current, local: event, state: "retain" };
  }
  return {
    current: {
      ...current,
      ...changed(current, event.change),
      at_ms: event.at_ms,
      position_ms: event.position_ms,
      revision: current.revision + 1,
    },
    event,
    state: "accepted",
  };
};

/** Map an exact [start, end) on the recording into the bytes retained by the current player. */
export const bufferRange = (
  snapshot: Session,
  edition: typeof Edition.Type,
  startMs: number,
  endMs: number
) => {
  const { buffer } = snapshot;
  if (
    buffer === null ||
    !sameEdition(snapshot.edition, edition) ||
    !Number.isSafeInteger(startMs) ||
    !Number.isSafeInteger(endMs) ||
    startMs < buffer.origin_ms ||
    endMs > buffer.end_ms ||
    startMs >= endMs
  ) {
    return null;
  }
  return {
    end_ms: endMs - buffer.origin_ms,
    sha256: buffer.sha256,
    start_ms: startMs - buffer.origin_ms,
  };
};
