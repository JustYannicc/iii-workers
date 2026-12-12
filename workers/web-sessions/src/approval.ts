// The intent of a write that goes ahead only if the page shows exactly what a person approved.
// web-sessions proves that the page showed these facts in this run; that a person approved them
// is person-approval's, in the service worker's handler, before it builds this.
import { Effect, Option, Schema } from "effect";
import type { OnBehalf } from "iii-effect/contract";
import type { requirePersonApproval } from "person-approval";

import { NotAllowed } from "./contracts.ts";
import type { Step } from "./contracts.ts";
import { digestOf } from "./preview.ts";

type Preview = Extract<Step, { readonly do: "preview" }>;

const isPreview = (step: Step): step is Preview => step.do === "preview";

/** Set only on an intent this module built: the kit's `run` takes no approval without it. */
export const Issued: unique symbol = Symbol("web-sessions approved write");

/** A write intent that carries an approval: only `approvedWrite` makes one. */
export interface ApprovedIntent {
  readonly [Issued]: true;
  readonly approved: Readonly<Record<string, string>>;
  readonly write: string;
}

/** What a service worker's spend or send function knows when it builds a write's approval. */
export interface ApprovedWrite {
  readonly account: string;
  /** The same steps as the preview run. */
  readonly steps: readonly Step[];
  /** The same words as the preview run. */
  readonly write: string;
  /**
   * What each preview must show, by its `as`: the facts the person approved, rebuilt from the
   * function's own arguments, never taken from a caller.
   */
  readonly shows: Readonly<Record<string, Schema.Json>>;
}

/**
 * The function whose write this is, as its contract says what it does in the person's name:
 * `spends` needs a preview that names what the person pays in total (`total`); `sends` and
 * `acts_physically` one that names to whom or to what it goes (`recipient`).
 */
export interface WritesFor {
  readonly id: string;
  readonly onBehalf?: OnBehalf | undefined;
}

/**
 * What `requirePersonApproval` answers once a person approved exactly this call: taken, so a
 * write is built only after it. Until person-approval's proof (which carries the contract and
 * the approved arguments) is on main, this is its answer as it is; the proof takes its place.
 */
export type PersonApproval = Effect.Success<
  ReturnType<typeof requirePersonApproval>
>;

/** The marks a person approves call by call: only these build an approved write. */
const APPROVED = new Set<OnBehalf>(["spends", "sends", "acts_physically"]);

type Mark = OnBehalf;

/** The fields a preview names as what a spend pays or where a send goes, by what they are. */
const namedIn = (onBehalf: Mark, p: Preview) => {
  if (onBehalf === "spends") {
    return p.total === undefined ? [] : [p.total.amount, p.total.currency];
  }
  return p.recipient === undefined ? [] : [p.recipient];
};

/**
 * Fails unless exactly one preview names what a spend pays in total (or to whom a send goes) and
 * the approved facts carry it: what the preview does not read is not compared, so these are.
 */
const carriesTheTerms = (
  site: string,
  onBehalf: Mark,
  input: ApprovedWrite,
  previews: readonly Preview[]
) => {
  const what =
    onBehalf === "spends"
      ? "what the person pays in total (total: { amount, currency })"
      : "to whom it goes (recipient)";
  const naming = previews.filter((p) => namedIn(onBehalf, p).length > 0);
  const [p] = naming;
  if (naming.length !== 1 || p === undefined) {
    return Effect.fail(
      new NotAllowed({
        reason: `a ${onBehalf === "spends" ? "spend" : "send"} names ${what} on exactly one preview; these steps have ${naming.length}. A site that does not show it cannot be written to this way`,
        site,
      })
    );
  }
  const keys = namedIn(onBehalf, p);
  const carried = Schema.decodeUnknownOption(
    Schema.Struct(
      Object.fromEntries(keys.map((key) => [key, Schema.NonEmptyString]))
    )
  )(input.shows[p.as]);
  return Option.isSome(carried)
    ? Effect.void
    : Effect.fail(
        new NotAllowed({
          reason: `the approved facts for ${p.as} carry no ${keys.join(" and ")}: the person approves ${what}`,
          site,
        })
      );
};

/**
 * The intent for `run`, or NotAllowed when the function is not marked as acting in the person's
 * name, a preview has nothing approved, or a spend no total (a send no recipient).
 */
export const approvedIntent = (
  site: string,
  writes: WritesFor,
  approval: PersonApproval,
  input: ApprovedWrite
) =>
  Effect.gen(function* approve() {
    const { onBehalf } = writes;
    if (onBehalf === undefined || !APPROVED.has(onBehalf)) {
      return yield* new NotAllowed({
        reason: `${writes.id} is ${onBehalf === undefined ? "not marked onBehalf" : `marked ${onBehalf}`}: a write built with approvedWrite is a spend, a send or a physical act, which the person approves call by call`,
        site,
      });
    }
    // When the person decided, on the trace of the write it lets go ahead.
    yield* Effect.annotateCurrentSpan({ approvedAt: approval.decidedAt });
    const previews = input.steps.filter(isPreview);
    const unshown = previews.find((p) => !Object.hasOwn(input.shows, p.as));
    if (previews.length === 0 || unshown !== undefined) {
      return yield* new NotAllowed({
        reason:
          unshown === undefined
            ? "a write's steps have no preview to approve"
            : `nothing approved for preview ${unshown.as}`,
        site,
      });
    }
    yield* carriesTheTerms(site, onBehalf, input, previews);
    const approved = new Map(
      previews.map((p) => [
        p.as,
        digestOf({
          account: input.account,
          as: p.as,
          site,
          steps: input.steps,
          value: input.shows[p.as] ?? null,
          write: input.write,
        }),
      ])
    );
    const intent: ApprovedIntent = {
      [Issued]: true,
      approved: Object.fromEntries(approved),
      write: input.write,
    };
    return intent;
  });
