// How each MCP server's accounts read on the Connections page (connect::mcp-accounts::list): from
// mcp-client's servers, joined with the entries it keeps for connect and connect's own records. An
// entry of the service's name that mcp-client does not keep for connect was set up by hand there:
// it is shown and never acted on, and so is one connect added that a hand-made entry collides
// with. Whether agent-guard denies agents the service's tools is said per service.
import { Effect, Option } from "effect";
import { implement } from "iii-effect";

import { mcpAccountsList, STOCK_READ_TIMEOUT_MS } from "./contracts.ts";
import type {
  McpAccess,
  McpAccountRefused,
  McpAccountState,
  McpRemovalStep,
} from "./contracts.ts";
import {
  entryOf,
  findManaged,
  mcpAccounts,
  mcpServices,
  serviceIds,
} from "./mcp-account-records.ts";
import type {
  KeptMcpAccountRecord,
  McpService,
} from "./mcp-account-records.ts";
import {
  guardAnswer,
  managedSnapshot,
  serversList,
} from "./mcp-client-calls.ts";
import type { Managed } from "./mcp-client-calls.ts";
import { accessForPage, revisionOf } from "./mcp-grant-state.ts";
import { guardCovers, guardGlob } from "./mcp-guard.ts";
import { labelOf, ofService, stateOf } from "./mcp-names.ts";
import { templateProblem } from "./mcp-oauth.ts";

/** One account as the page draws it. */
interface Shown {
  readonly access?: typeof McpAccess.Type;
  readonly label: string;
  readonly server: string;
  readonly by: "connect" | "hand" | "conflict";
  readonly state: McpAccountState;
  readonly removal_incomplete?: typeof McpRemovalStep.Type;
}

/**
 * What mcp-client answered: the answer, none when it could not be checked, too old, or not letting
 * connect keep entries.
 */
type Answer<A> = Option.Option<A> | "unsupported" | "not_managing";

const tried = <A, R>(
  effect: Effect.Effect<A, McpAccountRefused, R>
): Effect.Effect<Answer<A>, never, R> =>
  effect.pipe(
    Effect.map(Option.some),
    // Swallowed on purpose: the row says mcp-client could not be checked, or is too old.
    Effect.catchTag("McpAccountRefused", ({ code }) =>
      Effect.succeed<Answer<A>>(
        code === "unsupported" || code === "not_managing"
          ? code
          : Option.none<A>()
      )
    )
  );

/** The answer when there is one. */
const answerOf = <A>(answer: Answer<A>): Option.Option<A> =>
  answer === "unsupported" || answer === "not_managing"
    ? Option.none()
    : answer;

/** Who an entry is: added here, set up by hand, or added here with a hand-made entry on its name. */
const byOf = (
  mine: Managed | undefined,
  record: KeptMcpAccountRecord | undefined,
  listed: boolean
): Shown["by"] => {
  if (mine?.conflict === true) {
    return "conflict";
  }
  return mine !== undefined || (record !== undefined && !listed)
    ? "connect"
    : "hand";
};

/** One service's accounts: those connect added, and those set up by hand in mcp-client. */
const accountsOf = (
  service: McpService,
  ids: readonly string[],
  records: readonly KeptMcpAccountRecord[],
  listed: Option.Option<ReadonlyMap<string, string>>,
  kept: readonly Managed[]
): Shown[] => {
  const names = new Set([
    ...records.map(({ server }) => server),
    ...kept.map(({ server }) => server),
    ...Option.match(listed, {
      onNone: () => [],
      onSome: (servers) => [...servers.keys()],
    }),
  ]);
  return [...names]
    .filter((name) => ofService(name, service.id, ids))
    .toSorted()
    .map((name): Shown => {
      const record = records.find(({ server }) => server === name);
      const mine = findManaged(kept, name);
      const shown: Shown = {
        by: byOf(
          mine,
          record,
          Option.exists(listed, (servers) => servers.has(name))
        ),
        label: record?.label ?? labelOf(name, service.id),
        server: name,
        state: Option.match(listed, {
          onNone: (): McpAccountState => "unknown",
          onSome: (servers) => {
            if (mine?.stale !== true || mine.conflict) {
              return stateOf(servers.get(name));
            }
            return record === undefined || service.auth.scopes === undefined
              ? "remove_and_add"
              : "sign_in_again";
          },
        }),
      };
      const withRemoval =
        shown.by !== "connect" || record?.removing === undefined
          ? shown
          : { ...shown, removal_incomplete: record.removing };
      return record?.grant === undefined
        ? withRemoval
        : {
            ...withRemoval,
            access: { state: "unknown", revision: revisionOf(record) },
          };
    });
};

/** Whether mcp-client answered both lists, could not be checked, or is too old to keep entries. */
const reachOf = (
  listed: Answer<unknown>,
  managed: Answer<unknown>
): "ready" | "cant_check" | "unsupported" | "not_managing" => {
  if (Option.isNone(answerOf(listed))) {
    return "cant_check";
  }
  if (managed === "unsupported" || managed === "not_managing") {
    return managed;
  }
  return Option.isSome(managed) ? "ready" : "cant_check";
};

/** Whether agent-guard covers the service's accounts: ready, missing, or unknown when away. */
const guardOf = (answer: Effect.Success<typeof guardAnswer>, service: string) =>
  Option.match(answer, {
    onNone: () => "unknown" as const,
    onSome: (status) =>
      Option.isNone(guardCovers(status, service))
        ? ("ready" as const)
        : ("missing" as const),
  });

export const mcpAccountsListLive = implement(mcpAccountsList, () =>
  Effect.gen(function* listMcpAccounts() {
    const declared = yield* mcpServices;
    if (declared.length === 0) {
      return { services: [] };
    }
    const ids = yield* serviceIds;
    const records = yield* mcpAccounts.list;
    const [listed, managed] = yield* Effect.all(
      [tried(serversList), tried(managedSnapshot)],
      { concurrency: "unbounded" }
    );
    const snapshot = Option.getOrUndefined(answerOf(managed));
    const guard = yield* guardAnswer;
    const rows = [];
    for (const service of declared) {
      const problem = templateProblem(
        service.id,
        entryOf(service),
        snapshot?.templates
      );
      const reach = reachOf(listed, managed);
      const issue = problem === "changed" ? "not_managing" : problem;
      const kept = snapshot?.servers ?? [];
      const local = records.filter((record) => record.service === service.id);
      const shown = accountsOf(service, ids, local, answerOf(listed), kept);
      // Bound the entire batch. Slow binding reads must leave sign-in and Stop available.
      const checked = yield* Effect.forEach(
        shown,
        (row) =>
          Effect.gen(function* withAccess() {
            const record = local.find(({ server }) => server === row.server);
            if (!record) {
              return row;
            }
            const mine = findManaged(kept, row.server);
            const ready =
              problem === undefined &&
              row.state === "connected" &&
              mine?.conflict === false &&
              mine.fingerprint === record.fingerprint;
            const access = yield* accessForPage(service, record, ready);
            return access === undefined ? row : { ...row, access };
          }),
        { concurrency: 4 }
      ).pipe(Effect.timeoutOption(STOCK_READ_TIMEOUT_MS));
      rows.push({
        accounts: Option.getOrElse(checked, () => shown),
        guard: guardOf(guard, service.id),
        guard_glob: guardGlob(service.id),
        mcp_client: reach === "ready" ? (issue ?? reach) : reach,
        service: service.id,
      });
    }
    return { services: rows };
  })
);
