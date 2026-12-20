// How each MCP server's accounts read on the Connections page (connect::mcp-accounts::list): from
// mcp-client's servers, joined with the entries it keeps for connect and connect's own records. An
// entry of the service's name that mcp-client does not keep for connect was set up by hand there:
// it is shown and never acted on, and so is one connect added that a hand-made entry collides
// with. Whether agent-guard denies agents the service's tools is said per service.
import { Effect, Option } from "effect";
import { implement } from "iii-effect";

import { mcpAccountsList } from "./contracts.ts";
import type {
  McpAccountRefused,
  McpAccountState,
  McpRemovalStep,
} from "./contracts.ts";
import {
  findManaged,
  mcpAccounts,
  mcpServices,
  serviceIds,
} from "./mcp-account-records.ts";
import type { KeptMcpAccountRecord } from "./mcp-account-records.ts";
import { guardAnswer, managedList, serversList } from "./mcp-client-calls.ts";
import type { Managed } from "./mcp-client-calls.ts";
import { guardCovers, guardGlob } from "./mcp-guard.ts";
import { labelOf, ofService, stateOf } from "./mcp-names.ts";

/** One account as the page draws it. */
interface Shown {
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
  service: string,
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
    .filter((name) => ofService(name, service, ids))
    .toSorted()
    .map((name): Shown => {
      const record = records.find(({ server }) => server === name);
      const shown: Shown = {
        by: byOf(
          findManaged(kept, name),
          record,
          Option.exists(listed, (servers) => servers.has(name))
        ),
        label: record?.label ?? labelOf(name, service),
        server: name,
        state: Option.match(listed, {
          onNone: (): McpAccountState => "unknown",
          onSome: (servers) => stateOf(servers.get(name)),
        }),
      };
      return shown.by !== "connect" || record?.removing === undefined
        ? shown
        : { ...shown, removal_incomplete: record.removing };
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
      [tried(serversList), tried(managedList)],
      { concurrency: "unbounded" }
    );
    const kept = Option.getOrElse(answerOf(managed), () => []);
    const guard = yield* guardAnswer;
    const rows = [];
    for (const service of declared) {
      rows.push({
        accounts: accountsOf(
          service.id,
          ids,
          records.filter((record) => record.service === service.id),
          answerOf(listed),
          kept
        ),
        guard: guardOf(guard, service.id),
        guard_glob: guardGlob(service.id),
        mcp_client: reachOf(listed, managed),
        service: service.id,
      });
    }
    return { services: rows };
  })
);
