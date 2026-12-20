// Whether a worker may go onto the iii registry: only once it ran for real. Its package.json says
// so with the proof the maintainer recorded, on the day they installed it on their engine,
// connected an account where it needs one, and made a real call through it:
//   "iii": { "publish": { "proven": "2026-12-14", "call": "<worker>::<fn>", "trace": "<32 hex>" } }
// Names, hosts and accounts stay out: this repository is public. The notes live elsewhere.
import { Option, Schema } from "effect";

import { isOwnId } from "./stock-workers.ts";
import { TEMPLATES } from "./templates.ts";

/** What a worker's package.json records of the call that proved it. */
export interface Proof {
  /** The day of the proof, `YYYY-MM-DD`. */
  readonly proven: string;
  /** The function the real call went through, one of the worker's own. */
  readonly call: string;
  /** The trace id of that call, as `pnpm call` printed it. */
  readonly trace: string;
}

/** How a package.json stands to publishing. */
export type Opt =
  | { readonly kind: "off" }
  | { readonly kind: "proof"; readonly proof: Proof }
  | { readonly kind: "refused"; readonly problems: readonly string[] };

const RECORD_AS = `"iii": { "publish": { "proven": "YYYY-MM-DD", "call": "<worker>::<function>", "trace": "<32 lowercase hex>" } }`;
const FIELDS: ReadonlySet<string> = new Set(["call", "proven", "trace"]);

/** A real calendar day written `YYYY-MM-DD`. */
const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
  Schema.makeFilter((day: string) => {
    const time = Date.parse(`${day}T00:00:00Z`);
    return (
      !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === day
    );
  })
);
/** A trace id: 32 lowercase hex digits, not all zero (W3C's invalid id). */
const Trace = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{32}$/u),
  Schema.makeFilter((trace: string) => !/^0+$/u.test(trace))
);
/** The latest day anywhere on Earth now (UTC+14): a proof cannot be from later. */
const latestToday = (now: number) =>
  new Date(now + 14 * 3_600_000).toISOString().slice(0, 10);
/** The part of a package.json this reads; anything else in it is left alone. */
const Manifest = Schema.fromJsonString(
  Schema.Struct({
    iii: Schema.optional(
      Schema.Struct({ publish: Schema.optional(Schema.Unknown) })
    ),
  })
);
const Fields = Schema.Record(Schema.String, Schema.Unknown);

const decodeManifest = Schema.decodeUnknownOption(Manifest);
const decodeFields = Schema.decodeUnknownOption(Fields);
const decodeDay = Schema.decodeUnknownOption(Day);
const decodeCall = Schema.decodeUnknownOption(Schema.String);
const decodeTrace = Schema.decodeUnknownOption(Trace);
/** `iii.publish` of a package.json, when it has one; `false` says the same as none. */
const publishOf = (packageJson: string) => {
  const publish = Option.getOrUndefined(decodeManifest(packageJson))?.iii
    ?.publish;
  return publish === false ? undefined : publish;
};

/** Whether a package.json asks to be published at all, rightly or not. */
export const asksToPublish = (packageJson: string): boolean =>
  publishOf(packageJson) !== undefined;

/**
 * What a package.json's `iii.publish` says, checked against `worker`'s name and the ids its
 * contracts define. Absent or `false`: off. A template, or anything but a complete proof, is
 * refused, each problem named.
 */
export const optOf = (
  packageJson: string,
  worker: string,
  contractIds: readonly string[],
  now: number = Date.now()
): Opt => {
  const publish = publishOf(packageJson);
  if (publish === undefined) {
    return { kind: "off" };
  }
  if (TEMPLATES.includes(worker)) {
    return {
      kind: "refused",
      problems: [
        `${worker} is a template: publishing it would claim a public name for a test worker, so remove "iii.publish"`,
      ],
    };
  }
  const fields = Option.getOrUndefined(decodeFields(publish));
  if (fields === undefined) {
    return {
      kind: "refused",
      problems: [
        `"publish": ${JSON.stringify(publish)} is no longer enough: a worker is published only once it ran on the maintainer's engine. Record that proof as ${RECORD_AS}`,
      ],
    };
  }
  const proven = Option.getOrUndefined(decodeDay(fields.proven));
  const call = Option.getOrUndefined(decodeCall(fields.call));
  const trace = Option.getOrUndefined(decodeTrace(fields.trace));
  const problems: string[] = [];
  if (proven === undefined) {
    problems.push(`"proven" must be the day of the proof, as YYYY-MM-DD`);
  } else if (proven > latestToday(now)) {
    problems.push(`"proven" is ${proven}, a day still to come`);
  }
  if (call === undefined || !isOwnId(worker, call)) {
    problems.push(
      `"call" must be the id of one of ${worker}'s own functions the proving call went through`
    );
  } else if (!contractIds.includes(call)) {
    problems.push(
      `"call" names ${call}, which src/contracts.ts of ${worker} does not define`
    );
  }
  if (trace === undefined) {
    problems.push(
      `"trace" must be the 32 lowercase hex digits of that call's trace id, not all zero`
    );
  }
  const extra = Object.keys(fields).filter((key) => !FIELDS.has(key));
  if (extra.length > 0) {
    problems.push(
      `remove ${extra.map((key) => `"${key}"`).join(", ")}: the proof holds proven, call and trace, and nothing that names a person, host or account`
    );
  }
  return problems.length === 0 &&
    proven !== undefined &&
    call !== undefined &&
    trace !== undefined
    ? { kind: "proof", proof: { call, proven, trace } }
    : { kind: "refused", problems };
};

/** Whether the package.json records a proof, its call taken as a contract: the README's view. */
export const recordsProof = (packageJson: string, worker: string): boolean => {
  const fields = Option.getOrUndefined(decodeFields(publishOf(packageJson)));
  const call = Option.getOrUndefined(decodeCall(fields?.call));
  return (
    call !== undefined && optOf(packageJson, worker, [call]).kind === "proof"
  );
};

/** The message a refused worker stops with. */
export const refusedMessage = (
  worker: string,
  folder: string,
  problems: readonly string[]
): string =>
  [
    `${worker} may not be published: workers/${folder}/package.json has no valid proof.`,
    ...problems.map((problem) => `  - ${problem}`),
  ].join("\n");
