// What a person can do with a Google Doc that this worker cannot do yet. Each has its function
// already, under the name it will keep and with the input and output it will have, so a caller's
// code does not change the day its route is built; today it fails with NotOffered, naming why and
// the route planned for it. The contracts are in planned-editor.ts and planned-tools.ts (no Google
// API offers them; the route is iii's browser worker in the Docs editor) and planned-files.ts
// (another Google API offers them, outside the one origin this worker reaches).
import { Effect, Schema } from "effect";
import type { reads, writes } from "google-suite";
import { defineFunction, implement } from "iii-effect";
import type { FunctionSpec, WireSchema } from "iii-effect/contract";

import { Failure, NotOffered } from "./fields.ts";

/** iii's browser worker on Google's own page, behind the same function. */
export const BROWSER =
  "iii's browser worker in the Docs editor, once a person has signed the account in to Google in its profile";

interface Gap {
  /** What a person does, as the product's menus say it. */
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
}

const gaps = new Map<string, Gap>();

/** A function for something this worker cannot do yet: it fails with NotOffered, saying why. */
export const notOffered = <I extends object, O>(
  spec: Gap & {
    readonly id: string;
    readonly mark: typeof reads | typeof writes;
    readonly input: WireSchema<I>;
    readonly output: WireSchema<O>;
  }
) => {
  gaps.set(spec.id, spec);
  return defineFunction({
    ...spec.mark,
    description: `${spec.capability}. Not offered yet: ${spec.reason} Planned route: ${spec.route}. Fails with NotOffered until then.`,
    error: Schema.Union([Failure, NotOffered]),
    id: spec.id,
    input: spec.input,
    output: spec.output,
  });
};

/** What a refusing function answers once built when it only changes something. */
export const Done = Schema.Struct({ done: Schema.Boolean });

/** The handler of a refusing function: NotOffered, with its reason and route. */
export const refuse = <I, O>(
  contract: FunctionSpec<I, O, typeof Failure.Type | NotOffered>
) => {
  const gap = gaps.get(contract.id);
  return implement(contract, () =>
    Effect.fail(
      new NotOffered({
        capability: gap?.capability ?? contract.id,
        planned_route: gap?.route ?? "",
        reason: gap?.reason ?? "",
      })
    )
  );
};
