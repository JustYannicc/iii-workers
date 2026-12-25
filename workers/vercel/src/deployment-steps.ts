/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// One deployment as Vercel lists it: how far it has come, what may still come of it, and the events
// of the steps it took. Its address, name, branch, commit and people are never read.
import { given } from "connect/service";
import { Effect, Option, Schema } from "effect";

import type { DeploymentChanged } from "./event-contracts.ts";

// How far a deployment has come. It only grows, so it is what an event_id ends in.
const CREATED = 1;
const OVER = 2;
const PROMOTED = 3;
const ENDS: ReadonlyMap<string, DeploymentChanged["kind"]> = new Map([
  ["CANCELED", "canceled"],
  ["ERROR", "failed"],
  ["READY", "ready"],
]);

const LAST_MS = 8_640_000_000_000_000;
export const Time = Schema.Finite.check(
  Schema.isBetween({ maximum: LAST_MS, minimum: 0 })
);

/** What may still come of a deployment: its end, or its promotion once a production build is ready. */
export const Waits = Schema.Literals(["end", "promotion"]);
export type Waits = typeof Waits.Type;

/** A field a deployment is worth reading without: absent when Vercel gives it oddly. */
const ifReadable = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(
    Schema.UndefinedOr(schema).pipe(
      Schema.catchDecoding(() => Effect.succeedSome(undefined))
    )
  );

const Listed = Schema.Struct({
  created: Time,
  creator: ifReadable(Schema.Struct({ uid: Schema.String })),
  customEnvironment: ifReadable(Schema.Struct({ id: Schema.String })),
  ownerId: ifReadable(Schema.String),
  projectId: ifReadable(Schema.String),
  ready: ifReadable(Time),
  readyState: Schema.String,
  readySubstate: ifReadable(Schema.String),
  target: ifReadable(Schema.NullOr(Schema.String)),
  uid: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,100}$/u)),
});
export type Listed = typeof Listed.Type;
const listedIn = Schema.decodeUnknownOption(Listed);
const idIn = Schema.decodeUnknownOption(
  Schema.Struct({ uid: Listed.fields.uid })
);

/** Which deployments a look is about. */
export interface At {
  readonly account: string;
  /** A team's id, or "" for whatever Vercel answers when none is named. */
  readonly team: string;
}

/** The team as Vercel's own argument; one left undefined is not sent. */
export const teamIdOf = ({ team }: At) => (team === "" ? undefined : team);

/** An answer's deployments, and the ids of those that could not be read. */
export const readRows = (rows: readonly unknown[]) => {
  const read: Listed[] = [];
  const unreadable: string[] = [];
  for (const row of rows) {
    const one = Option.getOrUndefined(listedIn(row));
    if (one === undefined) {
      unreadable.push(Option.getOrUndefined(idIn(row))?.uid ?? "unknown");
    } else {
      read.push(one);
    }
  }
  return { read, unreadable };
};

/** How far it has come; 0 for one that is deleted, of which nothing is told. */
export const reachedBy = ({ readyState, readySubstate }: Listed) => {
  if (readyState === "DELETED") {
    return 0;
  }
  if (!ENDS.has(readyState)) {
    return CREATED;
  }
  return readyState === "READY" && readySubstate === "PROMOTED"
    ? PROMOTED
    : OVER;
};

const targetOf = ({ customEnvironment, target }: Listed) => {
  if (target === "production") {
    return "production";
  }
  return customEnvironment === undefined && (target ?? "preview") === "preview"
    ? "preview"
    : "custom";
};

/** What may still come of one, as `Waits` says; nothing once it is deleted. */
export const waitsFor = (one: Listed): Waits | undefined => {
  if (one.readyState === "DELETED") {
    return undefined;
  }
  if (!ENDS.has(one.readyState)) {
    return "end";
  }
  return one.readyState === "READY" &&
    one.target === "production" &&
    one.readySubstate !== "PROMOTED"
    ? "promotion"
    : undefined;
};

/** The events of the steps a deployment took since it was last told of. */
export const stepsOf = (
  at: At,
  one: Listed,
  { told, user }: { readonly told: number; readonly user: string }
) => {
  const { account } = at;
  const owner =
    one.ownerId?.startsWith("team_") === true ? one.ownerId : undefined;
  const reached = reachedBy(one);
  const creator = one.creator?.uid;
  const byAccount = creator === undefined ? undefined : creator === user;
  const steps = [
    { by: byAccount, kind: "created", step: CREATED, time: one.created },
    {
      by: byAccount,
      kind: ENDS.get(one.readyState),
      step: OVER,
      time: one.readyState === "READY" ? one.ready : undefined,
    },
    // Vercel says neither when nor by whom.
    { by: undefined, kind: "promoted", step: PROMOTED, time: undefined },
  ] as const;
  return steps.flatMap(
    ({ by, kind, step, time }): readonly DeploymentChanged[] =>
      kind === undefined || step <= told || step > reached
        ? []
        : [
            {
              account,
              deployment_id: one.uid,
              event_id: `${account}/${one.uid}/${step}`,
              kind,
              target: targetOf(one),
              ...given({
                at:
                  time === undefined ? undefined : new Date(time).toISOString(),
                by_account: by,
                project_id: one.projectId,
                team: teamIdOf(at) ?? owner,
              }),
            },
          ]
  );
};
