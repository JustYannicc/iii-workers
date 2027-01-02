// A worker's generated functions, each doing in a person's name what its entry in the worker's
// marks says. Reads and what runs are served here. What asks or refuses is served by the worker's
// own src/generated-handlers.ts, one handler written out per function (src/handlers.ts writes it),
// so that `pnpm check:worker` reads each approval; this module does what such a handler does once
// the person approved.
import { Effect, Option, Ref, Schema } from "effect";
import type { JsonSchema } from "effect";
import { defineFunction, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import {
  approvalOf,
  describeContract,
  describeId,
  implementDescription,
  NeedsPersonApproval,
} from "person-approval";
import type {
  ApprovalSpec,
  PersonApproved,
  Refusal as Refused,
} from "person-approval";

import { describedBy, failingAs, idOf, titled, titleOf } from "./api.ts";
import type {
  InputSchema,
  Operation,
  OperationTable,
  Refusal,
  Sender,
} from "./api.ts";
import { callOperation, neverSent } from "./call.ts";
import type { Calling } from "./call.ts";
import type { Given } from "./given.ts";
import {
  NOT_TAKEN,
  problemOf,
  refusedBecause,
  shownFor,
  shownWhole,
} from "./lines.ts";
import { markKey, marksProblems, takenBy } from "./marks.ts";
import type { Acts, Asks, Mark, Marks } from "./marks.ts";
import {
  BEFORE,
  heldToNames,
  looked,
  namesSchema,
  NotWhatWasApproved,
  readable,
  unchanged,
} from "./names.ts";
import { narrowed, openDefinitions } from "./narrow.ts";
import { NothingChanged } from "./nothing-changed.ts";
import { dotSegment } from "./request.ts";
import {
  ALWAYS_REFUSED,
  leftOut,
  refusedLine,
  withBefore,
} from "./said-in-contracts.ts";
import { schemasOf } from "./schemas.ts";
import type { WithSchemas } from "./schemas.ts";
import { begunSaid } from "./tasks.ts";
import type { TaskFailed } from "./tasks.ts";

/** What was there, and the call to send in place of the one given, when it is another. */
interface Looked {
  readonly call: Given | undefined;
  readonly now: Schema.Json;
}

/** The call to send, with what Atlassian would empty as it is; undefined when it goes as given. */
const keeping = <S, F, R>(
  { filled }: Asks<S, F, R>,
  given: Given,
  now: Schema.Json
) => {
  if (filled === undefined) {
    return Effect.succeed(undefined);
  }
  const whole = filled(given, now);
  if (whole === undefined) {
    return Effect.fail(
      new NotWhatWasApproved({
        reason: "rest_unreadable",
        what: "the rest of what is there",
      })
    );
  }
  return whole instanceof NotWhatWasApproved
    ? Effect.fail(whole)
    : Effect.succeed(whole);
};

/**
 * The functions of `tables`, marked as `marks` says. Throws, naming each, when a write has no
 * entry: src/contracts.ts is built of them, so the worker's tests and `pnpm check:worker` stop
 * there too.
 */
export const markedFunctions = <
  S extends Sender<F, R>,
  F,
  R,
  No extends F & Refused,
>(
  options: Omit<Calling<S, F, R>, "refuse"> & {
    readonly tables: readonly OperationTable[];
    readonly marks: Marks<S, F, R>;
    readonly refuse: (operation: Operation, refusal: Refusal) => No;
    /**
     * The reads whose answer is a credential, by `<segment>::<operation>`, each with who it is for
     * and why not an agent. Their contracts say it (`returnsCredential`), also where connect
     * withholds the field: the mark is what keeps an agent from the function.
     */
    readonly credentials?: Readonly<Record<string, string>>;
  }
) => {
  const { marks, tables } = options;
  const wrong = marksProblems(tables, marks, (table, operation) =>
    neverSent(options, table, operation)
  );
  const worker = tables[0]?.worker ?? "";
  if (wrong.length > 0) {
    throw new Error(
      `workers/${worker}/src/marks.ts does not say what every write does:\n${wrong.join("\n")}`
    );
  }
  type Failures =
    | F
    | NeedsPersonApproval
    | NothingChanged
    | NotWhatWasApproved
    | TaskFailed;
  type Contract = FunctionSpec<Given, unknown, Failures>;
  /** What each function was built of, by its id. */
  const built = new Map<
    string,
    {
      readonly mark: Mark<S, F, R> | undefined;
      readonly operation: Operation;
      readonly table: OperationTable;
    }
  >();
  /** The line of each function that asks, by its id. */
  const shows = new Map<string, (given: Given) => string>();
  const refused = refusedLine(worker);

  /**
   * One call. `held` runs the look at what it replaces, says what that was, and may give another
   * call to send in its place; its failure stops the call. The answer has `before` where the mark
   * reads it.
   */
  const acting = <F2, R2>(
    table: OperationTable,
    operation: Operation,
    { before }: Pick<Acts<S, F, R>, "before">,
    given: Given,
    held: (
      at: S,
      look: Effect.Effect<Schema.Json, F, R>
    ) => Effect.Effect<Looked, F | F2, R | R2>
  ) =>
    Effect.gen(function* acts() {
      const replaced = yield* Ref.make<Schema.Json>(null);
      const answer = yield* callOperation(
        options,
        table,
        operation,
        given,
        (at) =>
          held(at, before?.(given, at) ?? Effect.succeed(null)).pipe(
            Effect.tap(({ now }) => Ref.set(replaced, now)),
            Effect.map(({ call }) => call)
          )
      );
      return before === undefined
        ? answer
        : { answer, before: yield* Ref.get(replaced) };
    });

  const inputOf =
    (table: OperationTable) =>
    (input: InputSchema, operation: Operation): InputSchema => {
      const mark = marks[markKey(table, operation)];
      if (mark === undefined || "refuses" in mark) {
        return input;
      }
      const less = narrowed(table, input, takenBy(mark));
      return "asks" in mark
        ? {
            ...less,
            properties: {
              ...less.properties,
              names: namesSchema(mark.asks.names),
            },
          }
        : less;
    };
  const outputOf =
    (table: OperationTable) =>
    (output: JsonSchema.JsonSchema, operation: Operation) => {
      const mark = marks[markKey(table, operation)];
      return mark !== undefined && "before" in mark
        ? withBefore(output)
        : output;
    };

  /** One function's contract, what serves it when nobody is asked, and its line. */
  const functionOf = (table: OperationTable, found: WithSchemas) => {
    const { input, operation, output } = found;
    const id = idOf(table, operation);
    const failure = failingAs(options.failure, table, operation);
    const title = titleOf(operation);
    const plain = { error: failure, id, input, output, title: titled(title) };
    const mark = marks[markKey(table, operation)];
    // One that always refuses begins nothing.
    const begins =
      mark !== undefined && "refuses" in mark
        ? ""
        : begunSaid(table, operation);
    const about = `${describedBy(table, operation)}${begins}`;
    built.set(id, { mark, operation, table });
    if (mark === undefined) {
      const contract: Contract = defineFunction({
        ...plain,
        description: about,
        readOnly: true,
        returnsCredential: options.credentials?.[markKey(table, operation)],
      });
      const live = implement(contract, (given) =>
        callOperation(options, table, operation, given)
      );
      return { contract, live, says: undefined };
    }
    if ("refuses" in mark) {
      const refusing = {
        ...plain,
        description: `${about} Always refuses: ${mark.refuses}`,
        onBehalf: mark.mark,
        refuses: mark.refuses,
        title: titled(`${title} (not offered)`),
      };
      const contract: Contract =
        mark.mark === "nobody_else"
          ? defineFunction({ ...refusing, keeps: mark.keeps })
          : defineFunction({
              ...refusing,
              approvalDescribe: refused.id,
              error: Schema.Union([failure, NeedsPersonApproval]),
            });
      return { contract, live: undefined, says: undefined };
    }
    const checked = input.check(
      Schema.makeFilter(
        (given: Given) =>
          problemOf(mark, given, dotSegment(operation, given)?.reason) ?? true,
        "asks" in mark ? shownWhole(mark) : undefined
      )
    );
    if (mark.mark === "nobody_else") {
      const contract: Contract = defineFunction({
        ...plain,
        description: `${about}${leftOut(mark)}`,
        ...(mark.before !== undefined && {
          error: Schema.Union([failure, NothingChanged]),
        }),
        input: checked,
        inputNames: mark.inputNames,
        keeps: mark.keeps,
        onBehalf: mark.mark,
      });
      const live = implement(contract, (given) =>
        acting(table, operation, mark, given, (_, look) =>
          looked(look).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(new NothingChanged({ reason: "unreadable" })),
                onSome: (now) => Effect.succeed({ call: undefined, now }),
              })
            )
          )
        )
      );
      return { contract, live, says: undefined };
    }
    const contract: Contract = defineFunction({
      ...plain,
      approvalDescribe: describeId({ id }),
      description: `${about} Runs only once the person approved exactly this call.${leftOut(mark)}`,
      error: Schema.Union([failure, NotWhatWasApproved, NeedsPersonApproval]),
      input: checked,
      onBehalf: mark.mark,
    });
    // Of the arguments as they come: a call that will be refused gets a line too, which says so.
    const read = Schema.decodeUnknownOption(Schema.toCodecJson(input));
    const line = (given: Given) =>
      Option.match(read(given), {
        onNone: () => refusedBecause(NOT_TAKEN),
        onSome: (fits) =>
          shownFor(mark, fits, dotSegment(operation, fits)?.reason),
      });
    shows.set(id, line);
    // What the contract's input is checked with, so what is said of a call is what happens to it.
    const whyNot = (given: Given) =>
      Option.match(read(given), {
        onNone: () => NOT_TAKEN,
        onSome: (fits) =>
          problemOf(mark, fits, dotSegment(operation, fits)?.reason),
      });
    const says = implementDescription(
      describeContract({ ...contract, input: Schema.JsonObject }, whyNot),
      line
    );
    return { contract, live: undefined, says };
  };

  const functions = tables.flatMap((table) =>
    schemasOf(table, {
      defs: openDefinitions,
      input: inputOf(table),
      output: outputOf(table),
      withhold: options.withhold,
    }).map((found) => functionOf(table, found))
  );

  return {
    /**
     * What a function that asks does once the person approved it: every name the call carries is
     * held to what Atlassian says now, then the approved arguments are sent.
     */
    act: <P extends ApprovalSpec>(approval: PersonApproved<P>) =>
      Effect.gen(function* actsAsApproved() {
        const proven = approvalOf(approval);
        const id = Option.getOrUndefined(proven)?.contract.id ?? "";
        const found = built.get(id);
        if (
          Option.isNone(proven) ||
          found?.mark === undefined ||
          !("asks" in found.mark)
        ) {
          return yield* Effect.die(
            new Error("act is for the proof of a function whose mark asks")
          );
        }
        const given = yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
          proven.value.arguments
        ).pipe(Effect.orDie);
        const { mark, operation, table } = found;
        // What is there is read before the names are held to what the person approved, and once
        // more after where it goes back: that is what they approved, and still there.
        return yield* acting(table, operation, mark, given, (at, look) =>
          Effect.gen(function* heldToApproval() {
            const there = yield* looked(look);
            yield* heldToNames(mark.asks.names, given, at);
            if (Option.isNone(there)) {
              return yield* new NotWhatWasApproved({
                reason: "unreadable",
                what: BEFORE,
              });
            }
            const now = there.value;
            const call = yield* keeping(mark, given, now);
            if (call !== undefined) {
              // Only what goes back counts: a count or a time beside it moves by itself.
              const again = yield* keeping(mark, given, yield* readable(look));
              yield* unchanged(call, again);
            }
            return { call, now };
          })
        );
      }),
    /** Every operation's contract, in the order of the tables. */
    contracts: functions.map(({ contract }) => contract),
    /** The describe functions' contracts, the one of everything that refuses last. */
    lines: [...functions.flatMap(({ says }) => says?.spec ?? []), refused],
    /** The marks these functions were built of. */
    marks,
    /** What the person asked about a call of `id` reads; undefined for one nobody is asked about. */
    lineOf: (id: string, given: Given) => shows.get(id)?.(given),
    /** What a function that always refuses answers, for person-approval's `refusing`. */
    refusalOf: (contract: { readonly id: string }) => {
      const found = built.get(contract.id);
      if (found?.mark === undefined || !("refuses" in found.mark)) {
        throw new Error(`${contract.id} does not always refuse`);
      }
      const { mark, operation, table } = found;
      const refusal = neverSent(options, table, operation) ?? {
        reason: mark.refuses,
        route: mark.route,
      };
      return () => options.refuse(operation, refusal);
    },
    /** The reads, what runs without asking, and every describe function, served. */
    served: [
      ...functions.flatMap(({ live }) => live ?? []),
      ...functions.flatMap(({ says }) => says ?? []),
      implement(refused, () =>
        Effect.succeed({
          refused: ALWAYS_REFUSED,
          summary: "This will be refused: the function does nothing.",
        })
      ),
    ],
  };
};
