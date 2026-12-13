// `person-approval/testing`: for a worker's tests. A stand-in for approval-gate with receipts,
// behaving as the gate does (approval-gate's
// `receipts.rs` and `consume_receipt.rs`): only a person's allow of a held call leaves a receipt,
// kept for the digest of exactly the arguments the gate held; a consume takes it once. A hold, an
// allow rule, an "always allow" grant and mode `full` leave none. The digest is the gate's own
// rule, ported here with its test vectors, so a mismatch between the two shows in these tests and
// not first on an engine. The gate's own side is covered by its Rust tests.
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { defineFunction, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { consumeReceipt } from "./receipt.ts";

/** The key the engine adds to every object payload it delivers; the gate leaves it out. */
const ENGINE_CALLER_KEY = "_caller_worker_id";
const EXACT_INTEGER_LIMIT = 2 ** 53;

const byBytes = (a: string, b: string) =>
  Buffer.compare(Buffer.from(a, "utf-8"), Buffer.from(b, "utf-8"));

/**
 * The gate's canonical JSON: keys sorted by UTF-8 bytes, no whitespace, an integral number within
 * ±2^53 as an integer. Other numbers are written as JavaScript writes them with the exponent's `+`
 * dropped, which matches serde_json for the numbers a person approves; past 2^53 the two may
 * differ, which refuses, never approves.
 */
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).toSorted(([a], [b]) => byBytes(a, b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  if (typeof value === "number") {
    if (Number.isInteger(value) && Math.abs(value) <= EXACT_INTEGER_LIMIT) {
      return String(value === 0 ? 0 : value);
    }
    return String(value).replace("e+", "e");
  }
  return JSON.stringify(value);
};

export const argumentsDigest = (args: unknown): string => {
  let stripped = args;
  if (
    typeof args === "object" &&
    args !== null &&
    !Array.isArray(args) &&
    ENGINE_CALLER_KEY in args
  ) {
    const { [ENGINE_CALLER_KEY]: _caller, ...rest } = args as Record<
      string,
      unknown
    >;
    stripped = rest;
  }
  return `sha256:${createHash("sha256").update(canonicalJson(stripped)).digest("hex")}`;
};

/** What the gate did with an agent's call of a function. */
export type Mode =
  | "hold"
  | "person_allows"
  | "person_denies"
  | "allow_rule"
  | "grant"
  | "full";

export class GateStandIn {
  readonly asked: unknown[] = [];
  private readonly receipts = new Map<string, number>();
  private readonly spent = new Set<string>();

  clear() {
    this.asked.length = 0;
    this.receipts.clear();
    this.spent.clear();
  }

  /**
   * A person allows an agent's call of `spec` with `input`, as the call will carry it (the
   * contract's JSON form): the gate keeps a receipt for exactly that.
   */
  allow<I>(spec: FunctionSpec<I, unknown, unknown>, input: I, session: string) {
    this.decide(
      "person_allows",
      session,
      spec.id,
      Schema.encodeSync(spec.json.input)(input)
    );
  }

  /**
   * The gate decides an agent's call: only a person's allow leaves a receipt. A person's deny
   * (`person_denies`) leaves none, as the gate's `approval::resolve` issues one only for an allow,
   * so `consume` answers `no_allow` for it, exactly as for a hold: the gate's answer cannot tell a
   * deny from a call still waiting, and person-approval reads both as `not_allowed`.
   */
  decide(mode: Mode, session: string, functionId: string, args: unknown) {
    if (mode === "person_allows") {
      this.receipts.set(
        `${session}/${functionId}/${argumentsDigest(args)}`,
        1_700_000_000_000
      );
    }
  }

  get size() {
    return this.receipts.size;
  }

  /** `approval::receipt::consume`, as the gate serves it. */
  readonly consume = implement(consumeReceipt, (input) =>
    Effect.sync(() => {
      this.asked.push(input.arguments);
      const prefix = `${input.session_id}/${input.function_id}/`;
      const key = `${prefix}${argumentsDigest(input.arguments)}`;
      const decided = this.receipts.get(key);
      if (decided !== undefined) {
        this.receipts.delete(key);
        this.spent.add(key);
        return { approved: true, decided_at: decided };
      }
      if (this.spent.has(key)) {
        return { approved: false, refused: "used" as const };
      }
      const other = [...this.receipts.keys()].some((held) =>
        held.startsWith(prefix)
      );
      return {
        approved: false,
        refused: other ? ("arguments_changed" as const) : ("no_allow" as const),
      };
    })
  );
}

/**
 * The engine's `engine::functions::info` for the one id the package asks about, `approval::gate`,
 * which every approval-gate registers: with `gate` false, no gate runs.
 */
export const engineInfo = (gate: boolean) =>
  implement(
    defineFunction({
      description: "Describe functions.",
      id: "engine::functions::info",
      input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
      output: Schema.Struct({
        functions: Schema.Array(
          Schema.Struct({
            error: Schema.optionalKey(Schema.String),
            function_id: Schema.String,
          })
        ),
      }),
    }),
    ({ function_ids }) =>
      Effect.succeed({
        functions: function_ids.map((function_id) =>
          gate && function_id === "approval::gate"
            ? { function_id }
            : { error: "not_found", function_id }
        ),
      })
  );

/**
 * The contract as it will be once its route is built: the same, without `refuses`. A test serves
 * the route's code on it before the route is turned on, since `implement` takes only `refusing`
 * for a contract that says `refuses`. A worker's own code never imports this entry
 * (`pnpm check:worker`). An administering write has no route to build yet, so it throws.
 */
export const asBuilt = <I, O, E>(
  spec: FunctionSpec<I, O, E>
): FunctionSpec<I, O, E> => {
  if (spec.onBehalf === "administers") {
    throw new Error(
      `${spec.id}: an administering write refuses until a decider's own call exists; there is no built route to test`
    );
  }
  const { refuses: _refuses, ...built } = spec;
  return built;
};
