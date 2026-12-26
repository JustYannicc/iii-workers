// `google-suite/testing`: for the tests of the Google workers. One table of the calls that ask holds
// for each of them: nothing is sent without the person's approval of exactly that call, nothing is
// changed when Google has something else than they read, what goes out once both hold, and every
// field a call can give is in the line they read.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { given } from "connect/service";
import { wentTo } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Schema } from "effect";
import type { Result } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval/contract";
import { afterAll } from "vitest";

import { NotWhatWasApproved } from "./asking.ts";

type Json = typeof Schema.Json.Type;
const jsonOf = Schema.decodeUnknownSync(Schema.Json);

/** A contract as a caller without its types sees it: whatever fields it names arrive. */
export const untyped = ({ id }: { readonly id: string }) =>
  defineFunction({
    description: "As the engine passes it on.",
    id,
    input: Schema.Unknown,
    output: Schema.Unknown,
  });

type Describe<I> = FunctionSpec<
  { readonly arguments: I },
  { readonly summary: string },
  never
>;

/** A worker behind stand-ins for connect and the gate, and the requests it sent. */
interface Worker {
  readonly run: <A, E>(
    effect: Effect.Effect<A, E, IIIWorker>
  ) => Promise<Result.Result<A, E>>;
  readonly sent: readonly Sent[];
}
/** person-approval's stand-in for the gate, which only a worker's tests may import. */
interface Gate {
  readonly allow: <I, O, E>(
    contract: FunctionSpec<I, O, E>,
    input: I,
    session: string
  ) => void;
  readonly allowShownWhole: <I, O, E>(
    contract: FunctionSpec<I, O, E>,
    input: I,
    session: string
  ) => void;
  readonly clear: () => void;
  signing: { readonly key: KeyObject } | undefined;
}

/**
 * The gate's receipt key as a deployment gives it to a worker: its public half in a file the
 * environment names. Without it no answer can say that a person was shown a call whole.
 */
const receiptKey = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const folder = mkdtempSync(path.join(tmpdir(), "receipt-key-"));
  const file = path.join(folder, "approval-receipt.pub");
  writeFileSync(file, publicKey.export({ format: "pem", type: "spki" }));
  process.env.APPROVAL_RECEIPT_KEY_FILE = file;
  afterAll(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  return privateKey;
};

const SESSION = "s_1";

/** Calls of a worker's functions, by an agent whose person allowed them, or did not. */
export const askingOf = <There>(
  gate: Gate,
  worker: (there?: There) => Worker
) => {
  const key = receiptKey();
  return {
    /** What was sent, and how the call the person allowed, or refused, ended. */
    asked: async <I, O, E>(
      contract: FunctionSpec<I, O, E>,
      input: I,
      options: {
        /** Shown whole unless said otherwise; by its line, where they read no more than that. */
        readonly allowed?: boolean | "by its line";
        readonly there?: There;
      } = {}
    ) => {
      const { allowed = true } = options;
      gate.clear();
      gate.signing = { key };
      if (allowed === "by its line") {
        gate.allow(contract, input, SESSION);
      } else if (allowed) {
        gate.allowShownWhole(contract, input, SESSION);
      }
      const { run, sent } = worker(options.there);
      const result = await run(
        call(contract, input, { metadata: { __harness_session: SESSION } })
      );
      return {
        changes: sent.filter(({ method }) => method !== "GET"),
        failure: result._tag === "Failure" ? result.failure : undefined,
        result,
        sent,
      };
    },
    /** The lines the person would read for these calls. */
    linesOf: async <I>(
      describe: Describe<I>,
      inputs: readonly I[]
    ): Promise<readonly string[]> => {
      const result = await worker().run(
        Effect.all(inputs.map((input) => call(describe, { arguments: input })))
      );
      assert.ok(result._tag === "Success", JSON.stringify(result));
      return result.success.map(({ summary }) => summary);
    },
  };
};

/** A change of a call; undefined leaves a field out. */
type Change<I> = { readonly [K in keyof I]?: I[K] | undefined };

/** The call with a change, which its contract holds to be one. */
const changed = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  change: Change<I>
): I =>
  Schema.decodeUnknownSync(Schema.toType(contract.input))(
    given({ ...input, ...change })
  );

/** The changes of a call that a contract takes, and refuses beside the long texts of `crowd`. */
export const refusedWhenLong = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  crowd: Change<I>,
  changes: readonly Change<I>[]
): readonly Change<I>[] => {
  const isTaken = Schema.is(Schema.toType(contract.input));
  return [{}, ...changes].filter(
    (change) =>
      isTaken(given({ ...input, ...change })) &&
      !isTaken(given({ ...input, ...crowd, ...change }))
  );
};

/** An id says nothing to a person: what it names is in the line, and held against Google. */
export const KNOWN_BY_ITS_NAME: readonly never[] = [];

/** person-approval's check of a line, which only a worker's tests may import. */
type Unshown = <I extends object, O, E>(of: {
  readonly contract: FunctionSpec<I, O, E>;
  readonly crowd: Change<I>;
  readonly held: Readonly<Record<string, string>>;
  readonly lineOf: (input: I) => Promise<string>;
  readonly plain: I;
  readonly samples: readonly Change<I>[];
}) => Promise<readonly string[]>;

/** One function that asks: its call, what the call sends, and how its line changes with each field. */
export interface Spec<I, There> {
  /** The body of the request that changes something, when it has one. */
  readonly body?: Json;
  /** Long texts for it; leave it out where a call has none. */
  readonly crowd?: Change<I>;
  /** Calls that name something else than Google has; none where nothing is read again. */
  readonly elsewhere: readonly Change<I>[];
  readonly input: I;
  readonly line: string;
  /** Fields the line leaves out, or that no call has alone, by their path, each with what holds it. */
  readonly held?: Readonly<Record<string, string>>;
  /** Changes of fields inside the call's own, by name. */
  readonly nested?: Readonly<Record<string, readonly Change<I>[]>>;
  /** For each field a change of it, each of which the line shows. */
  readonly samples: { readonly [K in keyof I]-?: readonly Change<I>[] };
  readonly there?: There;
  /** The request that changes something, when its body alone does not say it. */
  readonly went?: string;
}

/** What is held of one function: each a test's name and its run. */
export interface Case {
  readonly id: string;
  readonly holds: readonly (readonly [string, () => Promise<void>])[];
}

/** The cases of a worker's table, over how it is asked. */
export const casesOf =
  <There>(
    { asked, linesOf }: ReturnType<typeof askingOf<There>>,
    unshownFields: Unshown
  ) =>
  <I extends object, O, E>(
    contract: FunctionSpec<I, O, E>,
    describe: Describe<I>,
    spec: Spec<I, There>
  ): Case => {
    const { id } = contract;
    const {
      crowd = {},
      elsewhere,
      held = {},
      input,
      nested = {},
      samples,
    } = spec;
    const there = spec.there === undefined ? {} : { there: spec.there };
    const all = [
      ...Object.values<readonly Change<I>[]>(samples),
      ...Object.values(nested),
    ].flat();
    return {
      holds: [
        [
          `${id} sends nothing the person did not approve`,
          async () => {
            const { failure, sent } = await asked(contract, input, {
              ...there,
              allowed: false,
            });
            assert.ok(failure instanceof NeedsPersonApproval, String(failure));
            assert.equal(sent.length, 0);
          },
        ],
        [
          `${id} approved is one request, what the line said`,
          async () => {
            const { changes, result } = await asked(contract, input, there);
            assert.ok(result._tag === "Success", JSON.stringify(result));
            const [made] = changes;
            assert.ok(made !== undefined && changes.length === 1);
            assert.deepEqual(jsonOf(made.body ?? null), spec.body ?? null);
            if (spec.went !== undefined) {
              assert.equal(wentTo(made), spec.went);
            }
          },
        ],
        [
          `${id} changes nothing when Google has something else than was approved`,
          async () => {
            const calls = elsewhere.map(async (other) => {
              const { changes, failure } = await asked(
                contract,
                changed(contract, input, other),
                there
              );
              return { changes: changes.length, failure };
            });
            for (const { changes, failure } of await Promise.all(calls)) {
              assert.ok(failure instanceof NotWhatWasApproved, String(failure));
              assert.equal(changes, 0);
            }
          },
        ],
        [
          `${id} says every field in its line`,
          async () => {
            const lineOf = async (one: I) => {
              const [line = ""] = await linesOf(describe, [one]);
              return line;
            };
            assert.equal(await lineOf(input), spec.line);
            const ids: Readonly<Record<string, string>> = Object.fromEntries(
              Object.entries<readonly Change<I>[]>(samples).flatMap(
                ([name, changes]) =>
                  changes.length === 0 ? [[name, "held against Google"]] : []
              )
            );
            assert.deepEqual(
              await unshownFields({
                contract,
                crowd,
                held: { ...ids, ...held },
                lineOf,
                plain: input,
                samples: all,
              }),
              []
            );
            assert.deepEqual(refusedWhenLong(contract, input, crowd, all), []);
          },
        ],
      ],
      id,
    };
  };

/** The functions that wait for the person's approval of a call, to hold a table to all of them. */
export const thatAsk = (
  handlers: readonly {
    readonly spec: {
      readonly id: string;
      readonly onBehalf?: string | undefined;
      readonly refuses?: string | undefined;
    };
  }[]
) =>
  handlers
    .flatMap(({ spec }) =>
      spec.onBehalf === "sends" && spec.refuses === undefined ? [spec.id] : []
    )
    .toSorted();
