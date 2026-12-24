// `google-suite/testing`: for the tests of the Google workers. One table of the calls that ask holds
// for each of them: nothing is sent without the person's approval of exactly that call, nothing is
// changed when Google has something else than they read, what goes out once both hold, and every
// field a call can give is in the line they read.
import assert from "node:assert/strict";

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

import { NotWhatWasApproved } from "./asking.ts";
import { isShown } from "./words.ts";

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
  readonly allowShownWhole: <I, O, E>(
    contract: FunctionSpec<I, O, E>,
    input: I,
    session: string
  ) => void;
  readonly clear: () => void;
}

const SESSION = "s_1";

/** Calls of a worker's functions, by an agent whose person allowed them, or did not. */
export const askingOf = <There>(
  gate: Gate,
  worker: (there?: There) => Worker
) => ({
  /** What was sent, and how the call the person allowed, or refused, ended. */
  asked: async <I, O, E>(
    contract: FunctionSpec<I, O, E>,
    input: I,
    options: { readonly allowed?: boolean; readonly there?: There } = {}
  ) => {
    gate.clear();
    if (options.allowed !== false) {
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
});

const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

/** Every property a JSON schema names, at any depth. */
const propertiesOf = (schema: Json): readonly string[] => {
  if (isList(schema)) {
    return schema.flatMap(propertiesOf);
  }
  return isObject(schema)
    ? Object.entries(schema).flatMap(([key, value]) => [
        ...(key === "properties" && isObject(value) ? Object.keys(value) : []),
        ...propertiesOf(value),
      ])
    : [];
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

/** An id says nothing to a person: what it names is in the line, and held against Google. */
export const KNOWN_BY_ITS_NAME: readonly never[] = [];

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
  /** What a line has whole however crowded it is. */
  readonly keeps: RegExp;
  /** Fields inside the call's own, by name. */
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
  <There>({ asked, linesOf }: ReturnType<typeof askingOf<There>>) =>
  <I, O, E>(
    contract: FunctionSpec<I, O, E>,
    describe: Describe<I>,
    spec: Spec<I, There>
  ): Case => {
    const { id } = contract;
    const { crowd = {}, elsewhere, input, nested = {}, samples } = spec;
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
            const sampled = new Set([
              ...Object.keys(samples),
              ...Object.keys(nested),
            ]);
            const { schema } = Schema.toJsonSchemaDocument(contract.input);
            assert.deepEqual(
              propertiesOf(jsonOf(schema)).filter((name) => !sampled.has(name)),
              []
            );
            const [plain = "", ...rest] = await linesOf(describe, [
              input,
              ...all.map((sample) => changed(contract, input, sample)),
            ]);
            assert.equal(plain, spec.line);
            const seen = new Set([plain]);
            for (const [at, line] of rest.entries()) {
              const sample = JSON.stringify(all[at]);
              assert.ok(!seen.has(line), `${sample} changes nothing: ${line}`);
              assert.doesNotMatch(line, /^This will be refused/u, sample);
              seen.add(line);
            }
          },
        ],
        [
          `${id} fits what the person is shown, its texts cut where it can be seen`,
          async () => {
            const [plain = ""] = await linesOf(describe, [
              changed(contract, input, crowd),
            ]);
            assert.ok(isShown(plain), `${plain.length}: ${plain}`);
            assert.match(plain, spec.keeps);
            if (spec.crowd !== undefined) {
              assert.match(plain, /…"/u);
            }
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
