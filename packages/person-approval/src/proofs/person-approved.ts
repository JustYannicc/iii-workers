// The proof `requirePersonApproval` hands back: a person allowed exactly this call, once, and the
// receipt is spent. A kit that spends, sends or deletes on their behalf takes it as an argument, so
// the pairing "the approval, then the act" is a type, not a source text `check:worker` matches.
//
// This is the trusted module (gdp-ts's `proofs/`): only it makes a `PersonApproved`, and only
// `requirePersonApproval` calls it. The type is branded with a symbol only this module holds, so
// an object literal cannot be one. A copy can (`{ ...proof }` copies the brand), so each value
// issued here also goes into a set only this module holds: `approvalOf` answers only for a value
// that set holds, which is one issued in this process.
import { Option, Predicate, Schema } from "effect";
import type { OnBehalf } from "iii-effect/contract";

/** What `requirePersonApproval` needs of a contract: its id, and its mark and schemas when it has them. */
export interface ApprovalSpec {
  readonly id: string;
  readonly onBehalf?: OnBehalf | undefined;
  readonly json?: { readonly input: Schema.Codec<unknown, unknown> };
}

/** The arguments a proof carries: the contract's decoded input, or JSON for a bare `{ id }`. */
export type ApprovedArguments<S> = S extends {
  readonly json: { readonly input: Schema.Codec<infer I, unknown> };
}
  ? I
  : Schema.Json;

const issuedHere = Symbol("person-approval/approved");
const issued = new WeakSet<object>();

/** A person approved exactly this call of `S`, once; only `requirePersonApproval` makes one. */
export interface PersonApproved<S extends ApprovalSpec> {
  readonly [issuedHere]: S;
  /** When the person decided, ms since the epoch, as the gate says it. */
  readonly decidedAt: number | undefined;
  readonly contract: {
    readonly id: S["id"];
    readonly onBehalf: OnBehalf | undefined;
  };
  /** The arguments the receipt was taken for, decoded by the contract (frozen). */
  readonly arguments: ApprovedArguments<S>;
}

/** What `approvalOf` reads back from a proof. */
export interface Approval {
  readonly contract: {
    readonly id: string;
    readonly onBehalf: OnBehalf | undefined;
  };
  readonly arguments: unknown;
  readonly decidedAt: number | undefined;
}

/** The key the engine adds to every object payload it delivers; the gate leaves it out. */
const ENGINE_CALLER_KEY = "_caller_worker_id";

const deepFreeze = <A>(value: A): A => {
  if (Predicate.isObjectOrArray(value) && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
    Object.freeze(value);
  }
  return value;
};

const isRecord = Schema.is(Schema.JsonObject);

/** What a caller sent, without the key the engine put beside it. */
export const withoutCaller = (sent: Schema.Json): Schema.Json =>
  isRecord(sent)
    ? Object.fromEntries(
        Object.entries(sent).filter(([key]) => key !== ENGINE_CALLER_KEY)
      )
    : sent;

/**
 * The arguments the receipt is taken for, as the proof carries them, from the payload the gate
 * saw: decoded by the contract when `spec` has its schemas (the engine's key is no field of it),
 * else that JSON without the engine's key. Read from a copy, so freezing it freezes nothing the
 * handler holds. `None` when the contract cannot decode it.
 */
export const approvedArguments = <S extends ApprovalSpec>(
  spec: S,
  payload: Schema.Json
): Option.Option<ApprovedArguments<S>> => {
  const copy = structuredClone(payload);
  const read: Option.Option<unknown> =
    spec.json === undefined
      ? Option.some(withoutCaller(copy))
      : Schema.decodeUnknownOption(spec.json.input)(copy);
  // SAFETY: `read` is `spec.json.input`'s decoded type when `spec` has schemas, which is what
  // `ApprovedArguments<S>` names then; without them it is the JSON payload, which it names
  // otherwise. TypeScript cannot follow a runtime branch into a conditional type of `S`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY above.
  return read.pipe(Option.map(deepFreeze)) as Option.Option<
    ApprovedArguments<S>
  >;
};

/** Only for `requirePersonApproval`, once the receipt is spent. */
export const issue = <S extends ApprovalSpec>(
  spec: S,
  approved: {
    readonly arguments: ApprovedArguments<S>;
    readonly decidedAt: number | undefined;
  }
): PersonApproved<S> => {
  const proof: PersonApproved<S> = Object.freeze({
    [issuedHere]: spec,
    arguments: approved.arguments,
    contract: Object.freeze({ id: spec.id, onBehalf: spec.onBehalf }),
    decidedAt: approved.decidedAt,
  });
  issued.add(proof);
  return proof;
};

/**
 * The approval `value` proves, when `requirePersonApproval` issued it in this process; `None` for
 * anything else that claims to be one, a forged object or a copy of a real proof included. Every
 * `PersonApproved` is an `Approval`, so a kit passes the proof it was given.
 */
export const approvalOf = (value: Approval): Option.Option<Approval> =>
  issued.has(value)
    ? Option.some({
        arguments: value.arguments,
        contract: value.contract,
        decidedAt: value.decidedAt,
      })
    : Option.none();
