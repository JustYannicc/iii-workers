// The intent of a write that goes ahead only if the page shows exactly what a person approved.
// web-sessions proves that the page showed these facts in this run; that a person approved them
// is person-approval's: the write is built from its proof (`PersonApproved`), which only
// `requirePersonApproval` makes, so a write cannot be built without the approval before it.
import { Effect, Option, Predicate, Schema } from "effect";
import type { OnBehalf } from "iii-effect/contract";
import { approvalOf } from "person-approval";
import type { Approval, ApprovalSpec, PersonApproved } from "person-approval";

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
  /** Spent by web-sessions at the commit: the write runs once. */
  readonly nonce: string;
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
  /**
   * Who can see what a send publishes, as the person approved it, when the page does not show it
   * (a profile's own fields): one of the function's arguments. Left out when the preview reads it.
   */
  readonly audience?: string | undefined;
}

/** 122 random bits, as 32 hex digits: what makes one approved write differ from every other. */
export const freshNonce = () => crypto.randomUUID().replaceAll("-", "");

/** The marks a person approves call by call: only these build an approved write. */
const APPROVED = new Set<OnBehalf>(["spends", "sends", "acts_physically"]);

type Mark = OnBehalf;

/** The fields a preview names as what a spend pays, or where a send goes or what it publishes. */
const namedIn = (onBehalf: Mark, p: Preview): string[] => {
  if (onBehalf === "spends") {
    return p.total === undefined ? [] : [p.total.amount, p.total.currency];
  }
  return [
    ...(p.recipient === undefined ? [] : [p.recipient]),
    ...(p.published?.content ?? []),
    ...(p.published?.audience === undefined ? [] : [p.published.audience]),
  ];
};

const TERMS = {
  send: "to whom it goes (recipient), or what it publishes and who can see it (published)",
  spend: "what the person pays in total (total: { amount, currency })",
};

/**
 * Fails unless exactly one preview names what a spend pays in total (or to whom a send goes, or
 * what it publishes) and the approved facts carry it: what the preview does not read is not
 * compared, so these are. A send that publishes says who can see it: read on the page when it
 * shows that, else stated in `audience` from the arguments the person approved.
 */
export const carriesTheTerms = (
  site: string,
  onBehalf: Mark,
  input: Pick<ApprovedWrite, "shows" | "audience">,
  previews: readonly Preview[],
  approvedFacts: ReadonlySet<string>
) => {
  const kind = onBehalf === "spends" ? "spend" : "send";
  const what = TERMS[kind];
  const refuse = (reason: string) =>
    Effect.fail(new NotAllowed({ reason, site }));
  const naming = previews.filter((p) => namedIn(onBehalf, p).length > 0);
  const [p] = naming;
  if (naming.length !== 1 || p === undefined) {
    return refuse(
      `a ${kind} names ${what} on exactly one preview; these steps have ${naming.length}. A site that does not show it cannot be written to this way`
    );
  }
  const keys = namedIn(onBehalf, p);
  const carried = Schema.decodeUnknownOption(
    Schema.Struct(
      Object.fromEntries(keys.map((key) => [key, Schema.NonEmptyString]))
    )
  )(input.shows[p.as]);
  if (Option.isNone(carried)) {
    return refuse(
      `the approved facts for ${p.as} carry no ${keys.join(" and ")}: the person approves ${what}`
    );
  }
  if (onBehalf === "spends" || p.published === undefined) {
    return input.audience === undefined
      ? Effect.void
      : refuse(
          "audience is for a send that publishes; these steps publish nothing"
        );
  }
  if (p.published.audience !== undefined) {
    return input.audience === undefined
      ? Effect.void
      : refuse(
          `preview ${p.as} reads who can see it (${p.published.audience}); leave audience out, so the page's own words are what is compared`
        );
  }
  const audience = input.audience?.trim() ?? "";
  if (audience === "" || !approvedFacts.has(input.audience ?? "")) {
    return refuse(
      `preview ${p.as} publishes, and the page does not show who can see it: audience says so, as one of the arguments the person approved`
    );
  }
  return Effect.void;
};

/**
 * The intent for `run`, or NotAllowed when the function is not marked as acting in the person's
 * name, a preview has nothing approved, or a spend no total (a send no recipient).
 */
/** Every text and number in a value, as text: the facts it holds, wherever they sit. */
export const factsIn = (value: Schema.Json): string[] => {
  if (value === null) {
    return [];
  }
  if (Predicate.isString(value)) {
    return [value];
  }
  if (Predicate.isNumber(value) || Predicate.isBoolean(value)) {
    return [String(value)];
  }
  if (Array.isArray(value)) {
    return value.flatMap(factsIn);
  }
  return Object.values(value).flatMap(factsIn);
};

/** The contract's mark, or NotAllowed unless it is one a person approves call by call. */
export const markOf = (site: string, approval: Approval) => {
  const { contract } = approval;
  const { onBehalf } = contract;
  return onBehalf !== undefined && APPROVED.has(onBehalf)
    ? Effect.succeed(onBehalf)
    : Effect.fail(
        new NotAllowed({
          reason: `${contract.id} is ${onBehalf === undefined ? "not marked onBehalf" : `marked ${onBehalf}`}: an approved write is a spend, a send or a physical act, which the person approves call by call`,
          site,
        })
      );
};

/** Every fact among the arguments the person approved. */
export const approvedFactsOf = (approval: Approval): ReadonlySet<string> =>
  new Set(
    factsIn(
      Option.getOrNull(
        Schema.decodeUnknownOption(Schema.Json)(approval.arguments)
      )
    )
  );

/** The approval a proof carries, or NotAllowed when it was not issued in this process. */
export const issuedApproval = (
  site: string,
  proof: PersonApproved<ApprovalSpec>
) =>
  Effect.gen(function* issued() {
    const approval = approvalOf(proof);
    if (Option.isNone(approval)) {
      return yield* new NotAllowed({
        reason:
          "the approval was not issued by requirePersonApproval in this process",
        site,
      });
    }
    return approval.value;
  });

export const approvedIntent = (
  site: string,
  approval: Approval,
  input: ApprovedWrite
) =>
  Effect.gen(function* approve() {
    const onBehalf = yield* markOf(site, approval);
    // The page must show the facts the person approved: none in `shows` from anywhere else.
    const approvedFacts = approvedFactsOf(approval);
    const stray = Object.entries(input.shows).find(([, shown]) =>
      factsIn(shown).some((fact) => !approvedFacts.has(fact))
    );
    if (stray !== undefined) {
      return yield* new NotAllowed({
        reason: `what preview ${stray[0]} must show holds a fact that is not among the arguments the person approved`,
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
    yield* carriesTheTerms(site, onBehalf, input, previews, approvedFacts);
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
      nonce: freshNonce(),
      write: input.write,
    };
    return intent;
  });

/**
 * The kit's write from person-approval's proof: refused unless `requirePersonApproval` issued it
 * in this process, then built for the contract the proof is for and the arguments it carries.
 */
export const approvedWriteOf = (
  site: string,
  proof: PersonApproved<ApprovalSpec>,
  input: ApprovedWrite
) =>
  issuedApproval(site, proof).pipe(
    Effect.flatMap((approval) => approvedIntent(site, approval, input))
  );

/**
 * A write of a service worker still on the old path (only those in check:worker's list, which
 * only shrinks): its own run's digests handed back as `approved`, and with them the proof of the
 * person's approval its handler asked for (`requirePersonApproval`, or a quote store's `spend`).
 * Going away once the list is empty.
 */
export interface LegacyIntent {
  readonly legacy: true;
  readonly write: string;
  readonly approved?: Readonly<Record<string, string>> | undefined;
  readonly proof?: PersonApproved<ApprovalSpec> | undefined;
}

/** What the kit's `run` takes: a read, a write to show the person, one approvedWrite built, or a write on the old path. */
export type KitIntent =
  | "read"
  | {
      readonly write: string;
      readonly approved?: undefined;
      readonly legacy?: undefined;
    }
  | ApprovedIntent
  | LegacyIntent;

/** The intent as `web-sessions::run` takes it, or NotAllowed for an approval the person did not give. */
export const wireIntent = (site: string, intent: KitIntent) =>
  Effect.gen(function* wire() {
    if (intent === "read") {
      return "read" as const;
    }
    if ("legacy" in intent && intent.legacy === true) {
      if (intent.approved === undefined) {
        return { legacy: true as const, write: intent.write };
      }
      // On the old path too, nothing acts without the person's approval: the kit sees its proof.
      const approval =
        intent.proof === undefined ? Option.none() : approvalOf(intent.proof);
      const mark = Option.getOrUndefined(approval)?.contract.onBehalf;
      if (mark === undefined || !APPROVED.has(mark)) {
        return yield* new NotAllowed({
          reason:
            "a write on the old path that acts carries the proof of the person's approval its handler asked for (requirePersonApproval, or a quote store's spend)",
          site,
        });
      }
      return {
        approved: intent.approved,
        legacy: true as const,
        write: intent.write,
      };
    }
    if (Issued in intent) {
      return {
        approved: intent.approved,
        nonce: intent.nonce,
        write: intent.write,
      };
    }
    if (intent.approved === undefined) {
      return { write: intent.write };
    }
    // An approval the kit did not build (one made by hand, or a run's own answer passed back).
    return yield* new NotAllowed({
      reason:
        "a write's approval is built with approvedWrite from what the person approved, never by hand",
      site,
    });
  });
