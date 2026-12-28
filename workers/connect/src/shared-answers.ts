// What the Connections page asks of other workers, asked of each of them once for every page that
// wants it. Several open pages, and a page that reads again on each change, would otherwise each ask
// every worker: callers at the same moment share one call, and a yes holds for a minute.
// What a worker needs to be connected is fixed when it starts, so it is asked once per connection.
import { Cache, Clock, Context, Effect, Exit, Layer, Option } from "effect";
import { call, CallFailed, connectionsContract, saidOnce } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import type { webAccountsList } from "./callees.ts";
import { ownRead, webCanSignIn } from "./callees.ts";
import type { Tool } from "./tool-shapes.ts";
import { askListing } from "./web-homes.ts";
import { workerSteps } from "./worker-steps.ts";
import { workerTools } from "./worker-tools.ts";

/** How long the page's list waits for a worker to say whether a sign-in can start. */
const AVAILABLE_TIMEOUT = "3 seconds";
/** A yes: starting a sign-in asks the worker itself again, so an old yes starts nothing. */
const YES_HOLDS = "1 minute";
/** A no, or no answer: what is missing may be back any moment. */
const NO_HOLDS = "3 seconds";
/** How long one worker has to say what it needs. */
const DECLARED_WITHIN = "5 seconds";
/** A worker that says nothing this long after it connected serves no declaration. */
const SETTLED_MS = 60_000;
/**
 * How long web-sessions has for each question about a site. The page waits 20 seconds for all rows
 * together, so a site that never answers costs only its own row.
 */
const SITE_WITHIN = "4 seconds";
/** How long a worker has to say which command-line tools use an account. */
const TOOLS_WITHIN = "3 seconds";
/** How long a worker's own read has to say whether its key works. */
const WORKS_WITHIN = "4 seconds";
/** More rows, sites or workers than one engine has. */
const CAPACITY = 500;

type Available = ReturnType<typeof workerSteps>["available"]["output"]["Type"];
type Site = typeof webCanSignIn.output.Type;
type Listing = typeof webAccountsList.output.Type;
export type Declaration = ReturnType<
  typeof connectionsContract
>["output"]["Type"];

/** Whether a worker's own read succeeded and, if not, the tag of its failure where it named one. */
export type Worked =
  | { readonly works: true }
  | { readonly tag: Option.Option<string>; readonly works: false };

/** A worker as the engine lists it. */
export interface Connected {
  readonly name: string;
  /** The engine's id of this connection: another one after the worker starts again. */
  readonly id?: string;
  readonly connected_at_ms?: number | null;
}

interface Answers {
  /** Whether a sign-in of a worker's service can start now; none when it did not say. */
  readonly available: (
    worker: string,
    service: string
  ) => Effect.Effect<Option.Option<Available>, never, IIIWorker>;
  /** A sign-in of a worker's service ended: what it said of the row is asked again. */
  readonly forgetAvailable: (
    worker: string,
    service: string
  ) => Effect.Effect<void>;
  /** A worker came or went: whatever answered no is asked again. */
  readonly forgetRefusals: Effect.Effect<void>;
  /** Whether a website's sign-in can start now; none when web-sessions did not say. */
  readonly site: (
    site: string
  ) => Effect.Effect<Option.Option<Site>, never, IIIWorker>;
  /** What web-sessions lists of a website, its sign-in homes among it; none when it did not say. */
  readonly listing: (
    site: string
  ) => Effect.Effect<Option.Option<Listing>, never, IIIWorker>;
  /** What a running worker says it needs; none for one that says nothing. */
  readonly declared: (
    worker: Connected
  ) => Effect.Effect<Option.Option<Declaration>, never, IIIWorker>;
  /** Whether a worker's own read succeeds; none, and nothing asked, for a read of another's. */
  readonly works: (
    worker: string,
    read: string
  ) => Effect.Effect<Option.Option<Worked>, never, IIIWorker>;
  /** The command-line tools a running worker says use an account; none when it did not say. */
  readonly tools: (
    worker: string
  ) => Effect.Effect<Option.Option<readonly Tool[]>, never, IIIWorker>;
}

export class SharedAnswers extends Context.Service<SharedAnswers, Answers>()(
  "connect/SharedAnswers"
) {}

const rowKey = (worker: string, service: string) => `${worker} ${service}`;

const NO_TOOLS: readonly Tool[] = [];

/** A worker's tools. One that serves no such list runs none, which is no failure to speak of. */
const askTools = (worker: string) =>
  Effect.suspend(() =>
    call(workerTools(worker), {}, { timeout: TOOLS_WITHIN })
  ).pipe(
    Effect.map(({ tools }) => tools),
    Effect.catchIf(
      (failure) =>
        failure._tag === "CallFailed" && failure.code === "function_not_found",
      () => Effect.succeed(NO_TOOLS)
    ),
    saidOnce(`Asking ${worker} which command-line tools use an account`, {
      say: "kind",
    })
  );

/** Asks a worker's own read. Its answer and its failure's words end here: only the tag goes on. */
const askWorks = (read: string) =>
  call(ownRead(read), {}, { timeout: WORKS_WITHIN }).pipe(
    Effect.match({
      onFailure: (failure): Worked => ({
        // A CallFailed is the engine's or the call's own word, not one the worker declared.
        tag:
          failure instanceof CallFailed
            ? Option.none()
            : Option.some(failure._tag),
        works: false,
      }),
      onSuccess: (): Worked => ({ works: true }),
    }),
    Effect.map(Option.some)
  );

/** Answers to one question by what it is asked about, each a yes, a no or none at all. */
const kept = <A>(
  ask: (about: string) => Effect.Effect<Option.Option<A>, never, IIIWorker>,
  isNo: (answer: Option.Option<A>) => boolean
) =>
  Effect.gen(function* keeping() {
    const refused = new Set<string>();
    const cache = yield* Cache.makeWith(
      (about: string) =>
        ask(about).pipe(
          Effect.tap((answer) =>
            Effect.sync(() => {
              if (isNo(answer)) {
                refused.add(about);
              }
            })
          )
        ),
      {
        capacity: CAPACITY,
        requireServicesAt: "lookup",
        timeToLive: (exit) =>
          Exit.isSuccess(exit) && !isNo(exit.value) ? YES_HOLDS : NO_HOLDS,
      }
    );
    return {
      forget: (about: string) => Cache.invalidate(cache, about),
      forgetRefusals: Effect.suspend(() => {
        const asked = [...refused];
        refused.clear();
        return Effect.all(
          asked.map((about) => Cache.invalidate(cache, about)),
          { discard: true }
        );
      }),
      of: (about: string) => Cache.get(cache, about),
    };
  });

export const sharedAnswersLayer = Layer.effect(
  SharedAnswers,
  Effect.gen(function* sharedAnswers() {
    const rows = yield* kept(
      (key) => {
        const [worker = "", service = ""] = key.split(" ");
        return call(
          workerSteps(worker).available,
          { service },
          { timeout: AVAILABLE_TIMEOUT }
        ).pipe(Effect.option);
      },
      // The row takes no answer as a yes, but it is none: what else the worker says is missing too.
      (answer) => Option.isNone(answer) || !answer.value.available
    );
    const sites = yield* kept(
      (site) =>
        call(webCanSignIn, { site }, { timeout: SITE_WITHIN }).pipe(
          Effect.option
        ),
      (answer) => Option.isNone(answer) || !answer.value.ready
    );
    const listings = yield* kept(
      (site) => askListing(site, SITE_WITHIN),
      Option.isNone
    );
    // Shared by the pages that ask together, and never older than a no may be: a tool that just
    // worked shows at the next read.
    const tools = yield* kept(askTools, () => true);
    const reads = yield* kept(
      askWorks,
      (answer) => Option.isNone(answer) || !answer.value.works
    );
    const said = new Map<
      string,
      { readonly id: string; readonly declared: Option.Option<Declaration> }
    >();
    return SharedAnswers.of({
      available: (worker, service) => rows.of(rowKey(worker, service)),
      declared: ({ connected_at_ms: since, id, name }) =>
        Effect.gen(function* declared() {
          const before = said.get(name);
          if (before !== undefined && before.id === id) {
            return before.declared;
          }
          const answer = yield* call(
            connectionsContract(name),
            {},
            { timeout: DECLARED_WITHIN }
          ).pipe(
            Effect.map((given) => ({ given: Option.some(given), ok: true })),
            Effect.catch((error: CallFailed) =>
              Effect.succeed({
                given: Option.none<Declaration>(),
                ok: error.code === "function_not_found",
              })
            )
          );
          // One that just connected may still be registering its functions.
          const settled =
            Option.isSome(answer.given) ||
            (since !== undefined &&
              since !== null &&
              (yield* Clock.currentTimeMillis) - since > SETTLED_MS);
          if (id !== undefined && answer.ok && settled) {
            said.set(name, { declared: answer.given, id });
          }
          return answer.given;
        }),
      forgetAvailable: (worker, service) =>
        rows.forget(rowKey(worker, service)),
      forgetRefusals: Effect.all(
        [
          rows.forgetRefusals,
          sites.forgetRefusals,
          tools.forgetRefusals,
          reads.forgetRefusals,
        ],
        { discard: true }
      ),
      listing: listings.of,
      site: sites.of,
      tools: tools.of,
      works: (worker, read) =>
        read.startsWith(`${worker}::`)
          ? reads.of(read)
          : Effect.succeed(Option.none()),
    });
  })
);
