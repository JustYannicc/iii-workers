// `person-approval/testing`: for a worker's tests. A stand-in for approval-gate with receipts,
// behaving as the gate does (approval-gate's
// `receipts.rs` and `consume_receipt.rs`): only a person's allow of a held call leaves a receipt,
// kept for the digest of exactly the arguments the gate held; a consume takes it once. A hold, an
// allow rule, an "always allow" grant and mode `full` leave none. Given a key (`signing`), it signs
// an approved answer as the gate does. The digest is the gate's own rule, ported with its test
// vectors, so a mismatch between the two shows in these tests and not first on an engine. The
// gate's own side is covered by its Rust tests.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  RECEIPT_KEY_ENV,
  RECEIPT_KEY_FILE,
  signedText,
} from "approval-receipt";
import type { Signed } from "approval-receipt";
import { Effect, Schema } from "effect";
import { call, defineFunction, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { argumentsDigest, withoutEnginesOwn } from "./canonical.ts";
import { consumeReceipt } from "./receipt.ts";
import { GATE_WAY } from "./ways.ts";

export { lineSaid, sameToThePerson } from "./same-to-the-person.ts";
export { saidRaw } from "./said-raw.ts";
export type { SaidRaw, Tries } from "./said-raw.ts";
export { droppedByWrites } from "./writes-drop.ts";
export type { Writes } from "./writes-drop.ts";
export { argumentsDigest, canonicalJson } from "./canonical.ts";
export { unshownFields } from "./line-fields.ts";
export { madeIn } from "./line-made.ts";
export type { LineFields } from "./line-fields.ts";
export { unmarkedAddresses } from "./line-lookalikes.ts";
export type { Addresses } from "./line-lookalikes.ts";
export { asTheGateAsks, toldOtherwise } from "./refused-told.ts";
export type { Told } from "./refused-told.ts";

/** When the stand-in spends a receipt, as the gate's clock would say it. */
const CONSUMED_AT = 1_700_000_000_500;

/**
 * How the stand-in signs an approved answer: with `key`, an Ed25519 private key a test generates
 * (`generateKeyPairSync("ed25519")`, never a file). `signs` changes what it signs and `answers`
 * what it answers after signing, for a test of a forged or altered answer.
 */
export interface Signing {
  readonly key: KeyObject;
  readonly signs?: (signed: Signed) => Signed;
  readonly answers?: (answer: SignedAnswer) => SignedAnswer;
}

/** An approved answer as the gate signs it. */
export interface SignedAnswer {
  readonly approved: true;
  readonly decided_at: number;
  readonly consumed_at?: number;
  readonly signature?: string;
  readonly shown_whole?: boolean;
}

/**
 * Who calls when the gate runs a call itself, for `testLayer({ caller: GATE_CALLER })`: the test's
 * calls then arrive as approval-gate's, as `runAfterYes` needs.
 */
export const GATE_CALLER = { worker: GATE_WAY.worker };

/** What the gate did with an agent's call of a function. */
export type Mode =
  | "hold"
  | "person_allows"
  | "person_denies"
  | "allow_rule"
  | "grant"
  | "full";

export class GateStandIn {
  /** The arguments of each consume, as the gate compares them: without the engine's own field. */
  readonly asked: unknown[] = [];
  /** The nonce of each consume, in order. */
  readonly nonces: (string | undefined)[] = [];
  /** How approved answers are signed; unsigned without it, as a gate before signed receipts. */
  signing: Signing | undefined;
  /**
   * Whether it reads `signed_only`, refusing as `unsigned` and keeping the receipt when it cannot
   * sign; false stands in for a gate from before, which spends the receipt and answers unsigned.
   */
  readsSignedOnly = true;
  /** Whether it reads `shown_whole`; false stands in for a gate from before, which ignores it. */
  readsShownWhole = true;
  private readonly wholes = new Set<string>();
  private readonly receipts = new Map<string, number>();
  private readonly spent = new Set<string>();

  clear() {
    this.asked.length = 0;
    this.nonces.length = 0;
    this.signing = undefined;
    this.readsSignedOnly = true;
    this.readsShownWhole = true;
    this.wholes.clear();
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
   * The same, where the person was shown the arguments whole and nothing was hidden: the only
   * allow that covers a call holding more than the gate's card shows.
   */
  allowShownWhole<I>(
    spec: FunctionSpec<I, unknown, unknown>,
    input: I,
    session: string
  ) {
    this.allow(spec, input, session);
    const args = Schema.decodeUnknownSync(Schema.Json)(
      Schema.encodeSync(spec.json.input)(input)
    );
    this.wholes.add(`${session}/${spec.id}/${argumentsDigest(args)}`);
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
        `${session}/${functionId}/${argumentsDigest(Schema.decodeUnknownSync(Schema.Json)(args))}`,
        1_700_000_000_000
      );
    }
  }

  /**
   * The other way in: a person said yes to a call from outside iii's chats, which the gate kept,
   * and the gate runs it itself, once. It has a session of its own, stamped on the call, and the
   * receipt is there only while the call runs. With `shownWhole`, the person was shown all of the
   * arguments. The calls of the layer it runs on have to come from the gate (`GATE_CALLER`), and
   * the worker needs the receipt key (`holdKey`): without it, it takes no such call.
   */
  runAfterYes<I, O, E>(
    spec: FunctionSpec<I, O, E>,
    input: I,
    { shownWhole = false }: { readonly shownWhole?: boolean } = {}
  ) {
    return Effect.suspend(() => {
      const session = `out_${randomBytes(16).toString("hex")}`;
      if (shownWhole) {
        this.allowShownWhole(spec, input, session);
      } else {
        this.allow(spec, input, session);
      }
      return call(spec, input, {
        metadata: { [GATE_WAY.stamp]: session },
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.forget(session);
          })
        )
      );
    });
  }

  /**
   * Gives the gate a new receipt key and the worker under test its public half, in the file the
   * environment names, as a deployment does. Call it after `clear`, which takes the gate's key
   * away. Returns what puts it all back, for the test's `onTestFinished`.
   */
  holdKey(): () => void {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const folder = mkdtempSync(path.join(tmpdir(), "receipt-key-"));
    const file = path.join(folder, RECEIPT_KEY_FILE);
    writeFileSync(file, publicKey.export({ format: "pem", type: "spki" }));
    const before = process.env[RECEIPT_KEY_ENV];
    process.env[RECEIPT_KEY_ENV] = file;
    this.signing = { key: privateKey };
    return () => {
      this.signing = undefined;
      if (before === undefined) {
        Reflect.deleteProperty(process.env, RECEIPT_KEY_ENV);
      } else {
        process.env[RECEIPT_KEY_ENV] = before;
      }
      rmSync(folder, { force: true, recursive: true });
    };
  }

  /** Drops the receipts of a session whose one call has ended. */
  private forget(session: string) {
    for (const key of this.receipts.keys()) {
      if (key.startsWith(`${session}/`)) {
        this.receipts.delete(key);
      }
    }
  }

  get size() {
    return this.receipts.size;
  }

  /** An approved answer, signed over exactly what the gate signs when `signing` is set. */
  private signed(input: typeof consumeReceipt.input.Type, decided: number) {
    const whole: { readonly shown_whole?: true } =
      input.shown_whole === true && this.readsShownWhole
        ? { shown_whole: true }
        : {};
    const answer: SignedAnswer = {
      approved: true,
      decided_at: decided,
      ...whole,
    };
    if (this.signing === undefined) {
      return answer;
    }
    const {
      key,
      signs = (same: Signed) => same,
      answers = (same: SignedAnswer) => same,
    } = this.signing;
    const text = signedText(
      signs({
        arguments: input.arguments,
        consumed_at: CONSUMED_AT,
        function_id: input.function_id,
        namespace: input.namespace,
        nonce: input.nonce ?? "",
        session_id: input.session_id,
        ...whole,
      })
    );
    return answers({
      ...answer,
      consumed_at: CONSUMED_AT,
      signature: sign(null, Buffer.from(text, "utf-8"), key).toString("base64"),
    });
  }

  /** `approval::receipt::consume`, as the gate serves it. */
  readonly consume = implement(consumeReceipt, (input) =>
    Effect.sync(() => {
      this.asked.push(withoutEnginesOwn(input.arguments));
      this.nonces.push(input.nonce);
      const cannotSign =
        this.signing === undefined || input.nonce === undefined;
      if (input.signed_only === true && this.readsSignedOnly && cannotSign) {
        return { approved: false, refused: "unsigned" as const };
      }
      const prefix = `${input.session_id}/${input.function_id}/`;
      const key = `${prefix}${argumentsDigest(input.arguments)}`;
      const decided = this.receipts.get(key);
      const lesser =
        input.shown_whole === true &&
        this.readsShownWhole &&
        !this.wholes.has(key);
      if (decided !== undefined && lesser) {
        return { approved: false, refused: "not_shown_whole" as const };
      }
      if (decided !== undefined) {
        this.receipts.delete(key);
        this.spent.add(key);
        return this.signed(input, decided);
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
