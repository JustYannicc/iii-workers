// The intent of a write that goes ahead only if the page shows exactly what a person approved.
// web-sessions proves that the page showed these facts in this run; that a person approved them
// is person-approval's: the write is built from its proof (`PersonApproved`), which only
// `requirePersonApproval` makes, so a write cannot be built without the approval before it.
import { Effect, Option, Predicate, Schema } from "effect";
import type { OnBehalf } from "iii-effect/contract";
import { approvalOf } from "person-approval";
import type { Approval, ApprovalSpec, PersonApproved } from "person-approval";

import { actRefusal, isAct, spellingsOf } from "./act.ts";
import { NotAllowed } from "./contracts.ts";
import type { Site, Step } from "./contracts.ts";
import { isReadable, tellsWhat } from "./deletion.ts";
import { actDigestOf, canonical } from "./preview.ts";
import { stepsRefusal } from "./run-rules.ts";
import { unreadRequest } from "./step-shape.ts";
import type { Approval as WireApproval } from "./step-shape.ts";

type Preview = Extract<Step, { readonly do: "preview" }>;

const isPreview = (step: Step): step is Preview => step.do === "preview";

/** Set only on an intent this module built: the kit's `run` takes no approval without it. */
export const Issued: unique symbol = Symbol("web-sessions approved write");

/**
 * A write intent that carries the person's approval: only `approvedWrite` makes one. It holds the
 * steps it was built for, and the kit's `run` takes it with those only; web-sessions holds it to
 * its account.
 */
export interface ApprovedIntent {
  readonly [Issued]: true;
  readonly approval: WireApproval;
  readonly steps: readonly Step[];
  readonly write: string;
}

/** What a service worker's function that asks the person knows when it builds a write's approval. */
export interface ApprovedWrite {
  readonly account: string;
  /** The origin the write runs on, as the run names it; the site's first when left out. */
  readonly origin?: string | undefined;
  /** The same steps as the preview run. */
  readonly steps: readonly Step[];
  /** The same words as the preview run. */
  readonly write: string;
  /**
   * What each preview must show, by its `as`: the facts the person approved, rebuilt from the
   * function's own arguments. Leave out an act's button words, which the site supplies.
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
const APPROVED = new Set<OnBehalf>([
  "spends",
  "sends",
  "acts_physically",
  "deletes_for_good",
]);

type Mark = WireApproval["contract"]["on_behalf"];

const isApprovedMark = (mark: OnBehalf | undefined): mark is Mark =>
  mark !== undefined && APPROVED.has(mark);

/** The fields a preview names as what a spend pays, what a deletion takes, or where a send goes. */
const namedIn = (onBehalf: Mark, p: Preview): string[] => {
  if (onBehalf === "spends") {
    return p.total === undefined ? [] : [p.total.amount, p.total.currency];
  }
  if (onBehalf === "deletes_for_good") {
    return [...(p.removed ?? [])];
  }
  return [
    ...(p.recipient === undefined ? [] : [p.recipient]),
    ...(p.published?.content ?? []),
    ...(p.published?.audience === undefined ? [] : [p.published.audience]),
  ];
};

const TERMS = {
  deletion: "what is deleted for good (removed)",
  send: "to whom it goes (recipient), or what it publishes and who can see it (published)",
  spend: "what the person pays in total (total: { amount, currency })",
};

/** What the approval of a mark is called; a physical act names what a send does. */
const kindOf = (onBehalf: Mark): keyof typeof TERMS => {
  if (onBehalf === "spends") {
    return "spend";
  }
  return onBehalf === "deletes_for_good" ? "deletion" : "send";
};

/** Why a deletion's facts tell the person nothing, or `named` is out of place; undefined if neither. */
const untoldDeletion = (
  kind: keyof typeof TERMS,
  named: string | undefined,
  facts: readonly string[],
  approvedFacts: ReadonlySet<string>
): string | undefined => {
  if (
    named !== undefined &&
    (kind !== "deletion" || !approvedFacts.has(named))
  ) {
    return "named says what a deletion for good takes, as one of the arguments the person approved";
  }
  const told = named === undefined ? facts : [...facts, named];
  return kind === "deletion" && !told.some(tellsWhat)
    ? "removed holds only an id, which tells the person nothing: name what goes as they know it (its name, its date), or say it in approvedJson's named"
    : undefined;
};

/**
 * Fails unless exactly one preview names what a spend pays in total (or what a deletion takes, to
 * whom a send goes, or what it publishes) and the approved facts carry it: what the preview does
 * not read is not compared, so these are. A send that publishes says who can see it: read on the
 * page when it shows that, else stated in `audience` from the arguments the person approved. A
 * deletion tells the person what goes, never only by an id; a json write that sends nothing but the
 * id states it in `named`.
 */
export const carriesTheTerms = (
  site: string,
  onBehalf: Mark,
  input: Pick<ApprovedWrite, "shows" | "audience"> & {
    readonly named?: string | undefined;
  },
  previews: readonly Preview[],
  approvedFacts: ReadonlySet<string>
) => {
  const kind = kindOf(onBehalf);
  const what = TERMS[kind];
  const refuse = (reason: string) =>
    Effect.fail(new NotAllowed({ reason, site }));
  const naming = previews.filter((p) => namedIn(onBehalf, p).length > 0);
  const [p] = naming;
  if (naming.length !== 1 || p === undefined) {
    const click =
      kind === "send"
        ? ". A single click with neither names its button instead, with act and the site's acts"
        : "";
    return refuse(
      `a ${kind} names ${what} on exactly one preview; these steps have ${naming.length}. A site that does not show it cannot be written to this way${click}`
    );
  }
  const keys = namedIn(onBehalf, p);
  const carried = Schema.decodeUnknownOption(
    Schema.Struct(
      Object.fromEntries(keys.map((key) => [key, Schema.NonEmptyString]))
    )
  )(input.shows[p.as]);
  const facts = Object.values(Option.getOrElse(carried, () => ({})));
  if (facts.length === 0 || !facts.every(isReadable)) {
    return refuse(
      `the approved facts for ${p.as} carry no ${keys.join(" and ")}: the person approves ${what}`
    );
  }
  const untold = untoldDeletion(kind, input.named, facts, approvedFacts);
  if (untold !== undefined) {
    return refuse(untold);
  }
  if (kind !== "send" || p.published === undefined) {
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
  return isApprovedMark(onBehalf)
    ? Effect.succeed(onBehalf)
    : Effect.fail(
        new NotAllowed({
          reason: `${contract.id} is ${onBehalf === undefined ? "not marked onBehalf" : `marked ${onBehalf}`}: an approved write is a spend, a send, a physical act or a deletion for good, which the person approves call by call`,
          site,
        })
      );
};

/** The arguments the person approved, as JSON; null when they are none. */
export const argumentsOf = (approval: Approval): Schema.Json =>
  Option.getOrNull(Schema.decodeUnknownOption(Schema.Json)(approval.arguments));

/** Every fact among the arguments the person approved. */
export const approvedFactsOf = (approval: Approval): ReadonlySet<string> =>
  new Set(factsIn(argumentsOf(approval)));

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

/** Both sides check every fact against the arguments. Only a button's words come from the site. */
export const approvalHolds = (
  site: string,
  approval: WireApproval,
  steps: readonly Step[],
  write: string,
  listed: Site["acts"]
) =>
  Effect.gen(function* holds() {
    const { contract, audience, shows } = approval;
    const mark = contract.on_behalf;
    const input = { audience, shows, steps };
    const approvedFacts = new Set(factsIn(approval.arguments));
    const stray = Object.entries(input.shows).find(([, shown]) =>
      factsIn(shown).some((fact) => !approvedFacts.has(fact))
    );
    if (stray !== undefined) {
      return yield* new NotAllowed({
        reason: `what preview ${stray[0]} must show holds a fact that is not among the arguments the person approved`,
        site,
      });
    }
    const previews = input.steps.filter(isPreview);
    const unshown = previews.find(
      (p) => !isAct(p) && !Object.hasOwn(shows, p.as)
    );
    if (previews.length === 0 || unshown !== undefined) {
      return yield* new NotAllowed({
        reason:
          unshown === undefined
            ? "a write's steps have no preview to approve"
            : `nothing approved for preview ${unshown.as}`,
        site,
      });
    }
    const unread = unreadRequest(input.steps);
    if (unread !== undefined) {
      return yield* new NotAllowed({
        reason: `step ${unread + 1} sends a request nothing compares with what the person approved: a write commits on the page its preview read, or goes through approvedJson`,
        site,
      });
    }
    const act = previews.find(isAct);
    const words = spellingsOf(listed, contract.id);
    if (act !== undefined) {
      if (words === undefined) {
        return yield* new NotAllowed({
          site,
          reason: "the site lists no button words for this function",
        });
      }
      const reason =
        stepsRefusal(steps, { approval, write }) ??
        actRefusal(act, approval, words);
      if (reason !== undefined) {
        return yield* new NotAllowed({ site, reason });
      }
      return {
        ...approval,
        act_digest: actDigestOf(site, approval, steps, write, words),
      };
    }
    if (words !== undefined || approval.act_digest !== undefined) {
      return yield* new NotAllowed({
        site,
        reason: "an approval for an act needs its button preview",
      });
    }
    yield* carriesTheTerms(site, mark, input, previews, approvedFacts);
    return approval;
  });

/** The kit's approved write from an approval: refused unless it holds what an approval must. */
export const approvedIntent = (
  site: string,
  approval: Approval,
  input: ApprovedWrite,
  listed?: Site["acts"]
) =>
  Effect.gen(function* approve() {
    const onBehalf = yield* markOf(site, approval);
    // When the person decided, on the trace of the write it lets go ahead.
    yield* Effect.annotateCurrentSpan({ approvedAt: approval.decidedAt });
    const bare: WireApproval = {
      account: input.account,
      arguments: argumentsOf(approval),
      contract: { id: approval.contract.id, on_behalf: onBehalf },
      nonce: freshNonce(),
      shows: input.shows,
    };
    // The origin it runs on, when the run names one: a run on another is refused.
    const wire: WireApproval =
      input.origin === undefined ? bare : { ...bare, origin: input.origin };
    const approved =
      input.audience === undefined
        ? wire
        : { ...wire, audience: input.audience };
    const checked = yield* approvalHolds(
      site,
      approved,
      input.steps,
      input.write,
      listed
    );
    const intent: ApprovedIntent = {
      [Issued]: true,
      approval: checked,
      steps: input.steps,
      write: input.write,
    };
    return intent;
  });

// Do not mint a second nonce from the same proof, even through another site's kit.
const usedForAct = new WeakSet<PersonApproved<ApprovalSpec>>();

/**
 * The kit's write from person-approval's proof: refused unless `requirePersonApproval` issued it
 * in this process, then built for the contract the proof is for and the arguments it carries.
 */
export const approvedWriteOf = (
  site: Site,
  proof: PersonApproved<ApprovalSpec>,
  input: ApprovedWrite
) =>
  Effect.gen(function* build() {
    const approval = yield* issuedApproval(site.id, proof);
    const intent = yield* approvedIntent(site.id, approval, input, site.acts);
    if (usedForAct.has(proof)) {
      return yield* new NotAllowed({
        site: site.id,
        reason: "this proof already built an act",
      });
    }
    if (intent.approval.act_digest !== undefined) {
      usedForAct.add(proof);
    }
    return intent;
  });

/** What the kit's `run` takes: a read, a write to show the person, or one approvedWrite built. */
export type KitIntent =
  | "read"
  | { readonly write: string; readonly approval?: undefined }
  | ApprovedIntent;

/**
 * The intent as `web-sessions::run` takes it, or NotAllowed: for an approval the kit did not
 * build, and for one offered with other steps, words, an account or an origin than it was built
 * for. `first` is the site's first origin, where a run that names none goes.
 */
export const wireIntent = (
  site: string,
  intent: KitIntent,
  run: {
    readonly account?: string | undefined;
    readonly origin?: string | undefined;
    readonly steps: readonly Step[];
  },
  first?: string
) =>
  Effect.gen(function* wire() {
    if (intent === "read") {
      return "read" as const;
    }
    if (Issued in intent) {
      if (canonical(run.steps) !== canonical(intent.steps)) {
        return yield* new NotAllowed({
          reason:
            "an approved write runs with the steps it was built for, and no others",
          site,
        });
      }
      if ((run.origin ?? first) !== (intent.approval.origin ?? first)) {
        return yield* new NotAllowed({
          reason: `an approved write runs on the origin it was approved for (${intent.approval.origin ?? first ?? "the site's first"}), and no other; nothing was sent`,
          site,
        });
      }
      return { approval: intent.approval, write: intent.write };
    }
    if (intent.approval === undefined) {
      return { write: intent.write };
    }
    // An approval the kit did not build, set by hand.
    return yield* new NotAllowed({
      reason:
        "a write's approval is built with approvedWrite from what the person approved, never by hand",
      site,
    });
  });
