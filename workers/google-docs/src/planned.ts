// What a person can do with a Google Doc that this worker cannot do yet. Each has its function
// already, under the name it will keep and with the input and output it will have, so a caller's
// code does not change the day its route is built; today it fails with NotOffered, naming why and
// the route planned for it (refusals.ts). The contracts are in planned-editor.ts and planned-tools.ts (no Google
// API offers them; the route is iii's browser worker in the Docs editor) and planned-files.ts
// (another Google API offers them, outside the one origin this worker reaches).
import { Schema } from "effect";
import { reads } from "google-suite";
import { change, refused } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";
import type { WireSchema } from "iii-effect/contract";
import type { LineOf } from "person-approval/line";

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

interface Planned<I, O> extends Gap {
  readonly id: string;
  readonly input: Schema.Codec<I, unknown>;
  readonly output: WireSchema<O>;
  /** What a person calls it. */
  readonly title: string;
}

/** What every one of them says of itself, and its gap kept for its refusal. */
const said = <I, O>(spec: Planned<I, O>) => {
  gaps.set(spec.id, spec);
  return {
    description: `${spec.capability}. Not offered yet: ${spec.reason} Planned route: ${spec.route}. Fails with NotOffered until then.`,
    error: Schema.Union([Failure, NotOffered]),
    id: spec.id,
    input: spec.input,
    output: spec.output,
    title: spec.title,
  };
};

/** A read this worker cannot do yet: it fails with NotOffered, saying why. */
export const readsLater = <I extends object, O>(spec: Planned<I, O>) =>
  defineFunction({ ...reads, ...said(spec) });

/** A change that would run without asking once its route is built. */
export const runsLater = <I extends object, O>(spec: Planned<I, O>) =>
  change({ ...said(spec), refuses: spec.reason });

/** One that would reach others, or that no single approval bounds, once its route is built. */
export const asksLater = <I extends object, O>(
  spec: Planned<I, O> & {
    readonly line: LineOf<I>;
    readonly onBehalf: "administers" | "sends";
  }
) =>
  refused({
    ...said(spec),
    line: spec.line,
    onBehalf: spec.onBehalf,
    refuses: spec.reason,
  });

/** What a refusing function answers once built when it only changes something. */
export const Done = Schema.Struct({ done: Schema.Boolean });

/** The refusal of a function that cannot act yet, with its reason and route. */
export const notYet = ({ id }: { readonly id: string }) => {
  const gap = gaps.get(id);
  return new NotOffered({
    capability: gap?.capability ?? id,
    planned_route: gap?.route ?? "",
    reason: gap?.reason ?? "",
  });
};
