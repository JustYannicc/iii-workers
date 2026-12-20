import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Namespace } from "./namespace.ts";

const noArguments = Schema.Record(Schema.String, Schema.Json).check(
  Schema.isMaxProperties(0)
);
const time = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const recent = Schema.Int.check(Schema.isGreaterThan(0));

// A complete snapshot. No keystrokes, coordinates, network names or caller-supplied identity.
export const Status = Schema.Struct({
  atHome: Schema.NullOr(Schema.Boolean),
  lastAgentInputMs: Schema.NullOr(time),
  lastHumanInputMs: Schema.NullOr(time),
  observedAtMs: time,
});

export const status = defineFunction({
  description:
    "Reads this device's latest presence snapshot. Times are Unix milliseconds.",
  id: "presence::status",
  input: noArguments,
  output: Status,
  readOnly: true,
});

const change = Schema.Struct({
  event_id: Schema.String.check(
    Schema.isPattern(/^[a-z][a-z0-9_-]*\/[1-9][0-9]*$/u)
  ).annotate({
    description:
      "The device namespace followed by / and its increasing revision. Every copy of a change has the same id.",
  }),
});

export const onChanged = defineFunction({
  description:
    "The presence snapshot changed. An authorized collector reads presence::status for the latest report.",
  id: "presence::on-changed",
  input: change,
  output: change,
  private: true,
});

const Answer = Schema.Union([
  Schema.Struct({ device: Namespace, state: Schema.Literal("active") }),
  Schema.Struct({
    device: Schema.Null,
    state: Schema.Literals(["unknown", "ambiguous"]),
  }),
]);

export const where = defineFunction({
  description:
    "Which device has the most recent human input? Returns no device when uncertain.",
  id: "presence::where",
  input: noArguments,
  output: Answer,
  readOnly: true,
});

export const Evidence = Schema.Struct({
  nowMs: time,
  policy: Schema.Struct({
    ambiguityMs: time,
    maxInputAgeMs: recent,
    maxSampleAgeMs: recent,
    shareDevice: Schema.Boolean,
  }),
  // The collector supplies the namespace and connection state outside the device's payload.
  sources: Schema.Array(
    Schema.Struct({
      namespace: Namespace,
      online: Schema.Boolean,
      snapshot: Schema.NullOr(Status),
    })
  ),
});

const decodeEvidence = Schema.decodeUnknownOption(Evidence, {
  onExcessProperty: "error",
});
const unknownDevice = { device: null, state: "unknown" } as const;

const consistent = (snapshot: typeof Status.Type, now: number) =>
  snapshot.observedAtMs <= now &&
  [snapshot.lastHumanInputMs, snapshot.lastAgentInputMs].every(
    (at) => at === null || at <= snapshot.observedAtMs
  );

/** Resolve one current snapshot per trusted namespace. A hidden answer and an absent one look alike. */
export const locate = (evidence: Schema.Json): typeof Answer.Type => {
  const decoded = decodeEvidence(evidence);
  if (decoded._tag === "None" || !decoded.value.policy.shareDevice) {
    return unknownDevice;
  }
  const { nowMs, policy, sources } = decoded.value;
  const seen = new Set<string>();
  const active: { device: string; at: number }[] = [];
  for (const { namespace, online, snapshot } of sources) {
    if (seen.has(namespace)) {
      return unknownDevice;
    }
    seen.add(namespace);
    if (!online || snapshot === null) {
      continue;
    }
    if (!consistent(snapshot, nowMs)) {
      return unknownDevice;
    }
    const at = snapshot.lastHumanInputMs;
    if (
      at !== null &&
      nowMs - at <= policy.maxInputAgeMs &&
      nowMs - snapshot.observedAtMs <= policy.maxSampleAgeMs
    ) {
      active.push({ at, device: namespace });
    }
  }
  const [first, second] = active.toSorted((a, b) => b.at - a.at);
  if (first === undefined) {
    return unknownDevice;
  }
  if (second !== undefined && first.at - second.at <= policy.ambiguityMs) {
    return { device: null, state: "ambiguous" };
  }
  return { device: first.device, state: "active" };
};

/** Suggest a device only. The caller must still authorize the actual playback request. */
export const audioTarget = (
  answer: typeof Answer.Type,
  available: readonly string[]
) =>
  answer.state === "active" && available.includes(answer.device)
    ? { function: "audio::play", namespace: answer.device }
    : null;
