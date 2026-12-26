// One call of an operation: refused unsent where Atlassian would not take it, else the request it
// becomes, sent as the account and to the site the call means. api.ts and marked.ts build the
// functions around it.
import type { Withheld } from "connect/contracts";
import { given as withGiven } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import type { Operation, OperationTable, Refusal, Sender } from "./api.ts";
import { textAt } from "./given.ts";
import type { Given } from "./given.ts";
import { dotSegment, requestOf } from "./request.ts";
import type { Documented } from "./schemas.ts";
import { scopeRefusal } from "./scopes.ts";
import { beginsTask, callBeginning } from "./tasks.ts";
import { bodyRefusal } from "./withheld.ts";

/** A search or a check Atlassian takes as a POST changes nothing: connect's kit is told so. */
const asRead = (
  { effect }: Operation,
  request: ReturnType<typeof requestOf>
): Parameters<Sender<never, never>["send"]>[0] => {
  const { method } = request;
  return effect === "read" && method === "POST"
    ? { ...request, method, reads: true }
    : request;
};

/** What every function of a table is built on; `failure` is the product's failure schema. */
export interface Calling<S extends Sender<F, R>, F, R> {
  readonly failure: Schema.Codec<F, unknown>;
  /** Resolves the call's account and site. */
  readonly at: (
    input: { readonly account?: string; readonly site?: string },
    keys: Readonly<Record<string, string>>
  ) => Effect.Effect<S, F, R>;
  /**
   * The scopes the product's service asks for. An operation none of whose scope sets is within
   * them fails with `refuse`, unsent; so does one answering a file when `at` gives no download.
   */
  readonly scopes?: readonly string[];
  readonly refuse?: (operation: Operation, refusal: Refusal) => F;
  /**
   * The service's `more_scopes`, which an account signed in before may lack. An operation that
   * needs one first has `granted` say that the call's account has it (`grantedLater`).
   */
  readonly later?: {
    readonly scopes: readonly string[];
    readonly granted: (
      account: string | undefined,
      operation: Operation
    ) => Effect.Effect<void, F, R>;
  };
  /**
   * Operations refused unsent whatever the scopes, by `<segment>::<operation>` (`ops::create-jec-channel`),
   * with why and what would make them callable: one whose answer is a credential, say.
   */
  readonly refused?: Readonly<Record<string, Refusal>>;
  /**
   * The service's `withhold`: connect answers `[withheld]` for each field it names, so those
   * fields of an answer take any JSON rather than what Atlassian documents.
   */
  readonly withhold?: readonly Withheld[];
}

const NO_DOWNLOAD: Refusal = {
  reason: "It answers with a file's bytes, and this worker gives no download.",
  route: "A download through connect's service.download.",
};

const NO_BEGIN: Refusal = {
  reason:
    "Atlassian only begins it, and this worker has no way to tell that from a failure.",
  route: "A begin beside send, by begins of the atlassian package.",
};

// An operation that documents no answer (204) answers null, whatever comes back.
const answersNothing = (operation: Operation) =>
  JSON.stringify(operation.output) === JSON.stringify({ type: "null" });

/** A path parameter that holds an id or a key the service gave: `id`, `page-id`, `issueIdOrKey`. */
const AN_ID = /(?:^id|-id|[a-z]Id)(?:OrKey)?$|[a-z]KeyOrId$/u;

/** Why `operation` is never sent, whatever a call says; undefined when it can be. */
export const neverSent = (
  options: {
    readonly refused?: Readonly<Record<string, Refusal>>;
    readonly scopes?: readonly string[];
    readonly later?: { readonly scopes: readonly string[] };
  },
  table: OperationTable,
  operation: Operation
): Refusal | undefined =>
  options.refused?.[`${table.segment}::${operation.name}`] ??
  (options.scopes === undefined
    ? undefined
    : scopeRefusal(
        operation,
        [...options.scopes, ...(options.later?.scopes ?? [])],
        table.worker
      ));

/** Whether only the service's `more_scopes` let an account call `operation`. */
const needsLater = (
  options: { readonly scopes?: readonly string[] },
  table: OperationTable,
  operation: Operation
) =>
  options.scopes !== undefined &&
  scopeRefusal(operation, options.scopes, table.worker) !== undefined;

/**
 * One call of `operation` with `given`, its answer Atlassian's. `ready` runs once everything that
 * can be refused without Atlassian was, and before the request is sent: its failure stops it, and a
 * call it answers is sent in place of `given`.
 */
export const callOperation = <
  S extends Sender<F, R>,
  F,
  R,
  F2 = never,
  R2 = never,
>(
  options: Calling<S, F, R>,
  table: OperationTable,
  operation: Documented,
  given: Given,
  ready: (at: S) => Effect.Effect<Given | undefined, F2, R2> = () =>
    Effect.succeed(undefined)
) =>
  Effect.gen(function* callsOperation() {
    const log = yield* EvlogLogger;
    // The ids in the path are what the call is about; they go on the wide event. A name somebody
    // chose, such as a property's, does not.
    const keys = Object.fromEntries(
      operation.params
        .filter(({ in: where, name }) => where === "path" && AN_ID.test(name))
        .map((param) => [param.name, textAt(given, param.name) ?? ""])
    );
    log.set({ [table.worker]: { operation: operation.name } });
    const refuseWith = (refusal: Refusal) =>
      Effect.gen(function* refused() {
        log.set({ [table.worker]: { refused: refusal.reason } });
        return yield* options.refuse === undefined
          ? Effect.die(new Error(refusal.reason))
          : Effect.fail(options.refuse(operation, refusal));
      });
    const early =
      neverSent(options, table, operation) ?? dotSegment(operation, given);
    if (early !== undefined) {
      return yield* refuseWith(early);
    }
    const at = yield* options.at(given, keys);
    if (options.later !== undefined && needsLater(options, table, operation)) {
      // Of the account the site was chosen for: the default can be another one by now, and what
      // that one was granted says nothing of the one the request goes out as.
      yield* options.later.granted(at.account, operation);
    }
    /** The request `call` becomes, unsent: refused with a credential in its body, or no download. */
    const built = (call: Given) => {
      const request = requestOf(table, operation, call, at.root);
      const late =
        bodyRefusal(request, options.withhold) ??
        (operation.file && at.download === undefined
          ? NO_DOWNLOAD
          : undefined) ??
        (beginsTask(table, operation) !== undefined && at.begin === undefined
          ? NO_BEGIN
          : undefined);
      return late === undefined ? Effect.succeed(request) : refuseWith(late);
    };
    const asGiven = yield* built(given);
    const filled = yield* ready(at);
    const request = filled === undefined ? asGiven : yield* built(filled);
    if (operation.file && at.download !== undefined) {
      // The file as the operation answers it: its bytes and type, not the answer's headers.
      const { base64, blanked, content_type } = yield* at.download(request);
      log.set({ [table.worker]: { file_changed: blanked === true } });
      return { ...withGiven({ blanked }), base64, content_type };
    }
    if (beginsTask(table, operation) !== undefined && at.begin !== undefined) {
      return yield* callBeginning(table, operation, at, at.begin, request);
    }
    const answer = yield* at.send(asRead(operation, request));
    if (answersNothing(operation)) {
      return null;
    }
    const came = answer ?? null;
    const { documented } = operation;
    if (documented !== undefined && !Schema.is(documented)(came)) {
      // That it did, and never what it was: an answer holds what people wrote.
      log.set({ [table.worker]: { undocumented_answer: operation.name } });
    }
    return came;
  });
