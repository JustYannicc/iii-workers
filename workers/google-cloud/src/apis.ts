// Keeping the APIs our Google services need switched on: one look, which asks connect what is needed
// and asks Google only when something new is needed, the last look was not all_on, or a day passed.
// apis-when.ts says when a look runs by itself.
import {
  isServiceAccount,
  listAccounts,
  listClients,
  listServices,
} from "connect/contracts";
import { ServiceUnavailable } from "connect/service-contract";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import {
  call,
  EvlogLogger,
  implement,
  saidOnce,
  sayOnChange,
} from "iii-effect";
import type { CallFailed } from "iii-effect/contract";
import { stateGet, stateSet } from "iii-effect/state";

import type { ProjectApis } from "./apis.contracts.ts";
import { ensureApis, lookAgain, Report, statusApis } from "./apis.contracts.ts";
import { apisFor, projectOf } from "./needed-apis.ts";
import { ensureProject } from "./project-apis.ts";
import { enabling } from "./service.ts";

/** The suite connect keeps the Google OAuth apps under. */
const SUITE = "google";
const SLOT = { key: "needed-apis", scope: "google-cloud" };
/** How long a project where everything is on is left alone, unless something new is needed. */
const REMEMBERED = Duration.days(1);
type Project = typeof ProjectApis.Type;
type Looked = typeof Report.Type;

/** A look that ended: which one, what it found, and whether it asked Google about every project. */
interface Latest {
  readonly turn: number;
  readonly report: Looked;
  readonly fresh: boolean;
}

/** What the looks of one worker share: one at a time, who asked, and when the last one settled. */
export class Looks extends Context.Service<
  Looks,
  {
    readonly asks: Queue.Queue<true>;
    readonly one: Semaphore.Semaphore;
    /** The last look that ended here, counted, so one that waited can take its answer. */
    readonly latest: Ref.Ref<Latest | undefined>;
    /** When a look last left nothing to come back for, in milliseconds. */
    readonly settled: Ref.Ref<number | undefined>;
  }
>()("google-cloud/Looks") {
  static readonly layer = Layer.effect(
    Looks,
    Effect.gen(function* looks() {
      return {
        asks: yield* Queue.sliding<true>(1),
        latest: yield* Ref.make<Latest | undefined>(undefined),
        one: yield* Semaphore.make(1),
        settled: yield* Ref.make<number | undefined>(undefined),
      };
    })
  );
}

/** Asks for a look, which apis-when.ts runs. */
export const ask = Looks.use(({ asks }) => Queue.offer(asks, true));

const orUnavailable =
  (service: string) =>
  <A, R>(asked: Effect.Effect<A, CallFailed, R>) =>
    asked.pipe(
      Effect.mapError(
        () => new ServiceUnavailable({ reason: "It did not answer.", service })
      )
    );

const decodeReport = Schema.decodeUnknownOption(Report);

const remembered = call(stateGet, SLOT).pipe(
  Effect.map((stored) => Option.getOrUndefined(decodeReport(stored)))
);

const remember = (report: Looked) =>
  call(stateSet, { ...SLOT, value: report }).pipe(
    saidOnce("remembering which Google APIs are on")
  );

/** What connect says is needed, where, and who could do it: those signed in first, the default first. */
const wanted = Effect.gen(function* wanted() {
  const [clients, registered, accounts] = yield* Effect.all(
    [call(listClients, {}), call(listServices, {}), call(listAccounts, {})],
    { concurrency: "unbounded" }
  ).pipe(orUnavailable("connect"));
  const projects = clients.clients.flatMap(({ client_id, suite }) => {
    const number =
      suite === SUITE && client_id !== undefined
        ? projectOf(client_id)
        : undefined;
    return number === undefined ? [] : [number];
  });
  return {
    accounts: accounts.accounts
      .filter(isServiceAccount)
      // One from before Google Cloud was kept apart lists it still, with a sign-in that is not its.
      .filter(
        (row) =>
          row.service === enabling.service.suite?.id &&
          row.services.includes(enabling.id)
      )
      .toSorted(
        (a, b) =>
          Number(b.status === "connected") - Number(a.status === "connected") ||
          Number(b.default) - Number(a.default) ||
          a.account.localeCompare(b.account)
      ),
    needed: apisFor(registered.services.map(({ id }) => id)),
    projects: [...new Set(projects)],
  };
});

/** Whether everything needed was on when Google was last asked, less than a day ago. */
const stillOn = (
  last: Project | undefined,
  needed: readonly string[],
  now: number
): last is Project => {
  if (last?.outcome !== "all_on") {
    return false;
  }
  const on = new Set([...last.already_on, ...last.switched_on]);
  return (
    now - Date.parse(last.checked_at) < Duration.toMillis(REMEMBERED) &&
    needed.every((api) => on.has(api))
  );
};

const nothingToDo = (
  projects: readonly string[],
  needed: readonly string[]
): string | undefined => {
  if (projects.length === 0) {
    return "Connect has no Google OAuth app yet, so there is no project to switch APIs on in.";
  }
  return needed.length === 0
    ? "No Google service is registered with Connect yet, so no API is needed."
    : undefined;
};

/** One look. `asksAnyway` asks Google whatever is remembered: a call of apis::ensure, never a look by itself. */
const look = Effect.fnUntraced(function* look(asksAnyway: boolean) {
  const log = yield* EvlogLogger;
  const { accounts, needed, projects } = yield* wanted;
  const last = Option.getOrUndefined(
    yield* remembered.pipe(saidOnce("reading which Google APIs are on"))
  );
  const idle = nothingToDo(projects, needed);
  if (idle !== undefined) {
    log.set({ cloud: { apis: { needed: needed.length, projects: 0 } } });
    const report: Looked = { message: idle, projects: [] };
    if (last?.message !== idle) {
      yield* remember(report);
    }
    return { fresh: true, report };
  }
  const before = last?.projects ?? [];
  const now = yield* Clock.currentTimeMillis;
  const found: Project[] = [];
  let asked = 0;
  for (const number of projects) {
    const known = before.find((row) => row.project_number === number);
    if (!asksAnyway && stillOn(known, needed, now)) {
      found.push(known);
      continue;
    }
    asked += 1;
    const project = yield* ensureProject(number, needed, accounts);
    found.push(project);
    // Said once when it starts or changes, and once when everything is on again.
    if (project.outcome !== "switching_on") {
      // Logged in words on purpose: a sentence of this worker's about Google APIs, by their names.
      yield* sayOnChange(
        `keeping the APIs of Google Cloud project ${number} on`,
        project.message
      );
    }
  }
  const report: Looked = { projects: found };
  if (asked > 0) {
    yield* remember(report);
  }
  log.set({
    cloud: {
      apis: {
        asked,
        needed: needed.length,
        outcomes: found.map(({ outcome }) => outcome),
        projects: found.length,
        refused: found.flatMap(({ refused }) => refused.map(({ api }) => api)),
        switched_on:
          asked === 0 ? 0 : found.flatMap((row) => row.switched_on).length,
      },
    },
  });
  return { fresh: asked === projects.length, report };
});

/**
 * One look at a time. One that waited for another takes its answer where that asked Google too: it
 * ended after this one was asked for, so nothing is read or switched on twice.
 */
export const lookOnce = Effect.fnUntraced(function* lookOnce(
  asksAnyway: boolean
) {
  const { latest, one, settled } = yield* Looks;
  const before = (yield* Ref.get(latest))?.turn ?? 0;
  return yield* Effect.gen(function* alone() {
    const other = yield* Ref.get(latest);
    if (
      other !== undefined &&
      other.turn > before &&
      (other.fresh || !asksAnyway)
    ) {
      return other.report;
    }
    const { fresh, report } = yield* look(asksAnyway);
    yield* Ref.set(latest, { fresh, report, turn: (other?.turn ?? 0) + 1 });
    // One Google is still working on, or did not answer for, is looked at again on the next tick.
    const waits = report.projects.some(
      ({ outcome }) => outcome === "switching_on" || outcome === "unavailable"
    );
    const now = yield* Clock.currentTimeMillis;
    yield* Ref.set(settled, waits ? undefined : now);
    return report;
  }).pipe(Semaphore.withPermits(one, 1));
});

export const ensureLive = implement(ensureApis, () => lookOnce(true));

export const statusLive = implement(statusApis, () =>
  remembered.pipe(
    orUnavailable("state"),
    Effect.map(
      (report): Looked =>
        report ?? {
          message: "The needed Google APIs were not looked at yet.",
          projects: [],
        }
    )
  )
);

export const lookAgainLive = implement(lookAgain, () =>
  ask.pipe(Effect.as({ asked: true }))
);
