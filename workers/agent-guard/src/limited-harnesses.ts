// Chats may do less than the lists let every agent do, in every harness `unlimitedHarnesses` does not
// name: `limitedToTurns` is what they may call only in a turn that goes back to a person, and
// `limitedNever` what they may not call at all. These two only refuse; they open nothing. Which harness
// runs the chat and whose turn it is counts from the harness's own call alone. A harness nobody named
// is held to the limits from its first call, and so is a call of which the guard cannot tell who made
// it, or whose harness gives no name: a new agent can appear while the engine runs.
import { firstMatch } from "./globs.ts";
import type { Origin } from "./person-chats.ts";

/** The settings, their functions as in `deny`: `*` for any characters, `namespace/pattern` for one. */
export interface HarnessLimits {
  readonly limitedNever: readonly string[];
  readonly limitedToTurns: readonly string[];
  readonly unlimitedHarnesses: readonly string[];
}

/** Who asks the guard: the harness, another worker (a door for agents outside a chat), or it is not known. */
export type AskedBy = "harness" | "other" | "unknown";

export interface Asked {
  readonly by: AskedBy;
  readonly from: Origin;
}

const isLimited = (
  { unlimitedHarnesses }: HarnessLimits,
  asked: Asked | undefined
): boolean => {
  if (asked?.by === "other") {
    return false;
  }
  return (
    asked === undefined ||
    asked.by === "unknown" ||
    asked.from.harness === undefined ||
    !unlimitedHarnesses.includes(asked.from.harness)
  );
};

/** Whether the limits name a function, in any of `namespaces`: whether who asks matters for it. */
export const isNamed = (
  { limitedNever, limitedToTurns }: HarnessLimits,
  functionId: string,
  namespaces: readonly (string | undefined)[]
): boolean =>
  namespaces.some(
    (namespace) =>
      firstMatch(
        [...limitedNever, ...limitedToTurns],
        functionId,
        namespace
      ) !== undefined
  );

/** Which limit refuses the call, if one does, and the entry that names the function. */
export const refusedByLimit = (
  limits: HarnessLimits,
  functionId: string,
  namespaces: readonly (string | undefined)[],
  asked: Asked | undefined
):
  | {
      readonly basis: "harness_never" | "harness_turn";
      readonly matched: string;
    }
  | undefined => {
  if (!isLimited(limits, asked)) {
    return undefined;
  }
  const named = (globs: readonly string[]) =>
    namespaces
      .map((namespace) => firstMatch(globs, functionId, namespace))
      .find((glob) => glob !== undefined);
  const never = named(limits.limitedNever);
  if (never !== undefined) {
    return { basis: "harness_never", matched: never };
  }
  const isPersonsTurn = asked?.by === "harness" && asked.from.turn;
  const turn = isPersonsTurn ? undefined : named(limits.limitedToTurns);
  return turn === undefined
    ? undefined
    : { basis: "harness_turn", matched: turn };
};
