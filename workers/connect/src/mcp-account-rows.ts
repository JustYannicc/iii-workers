// Read one snapshot for both kinds of account. Only managed entries can carry grants.
import { Effect, Option, Struct } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { mcpAccountsList, STOCK_READ_TIMEOUT_MS } from "./contracts.ts";
import type {
  McpAccess,
  McpAccountState,
  McpProof,
  McpRemovalStep,
} from "./contracts.ts";
import {
  entryOf,
  findManaged,
  interruptedPut,
  mcpServices,
  serviceIds,
} from "./mcp-account-records.ts";
import type {
  KeptMcpAccountRecord,
  McpService,
} from "./mcp-account-records.ts";
import { mcpChecks, proofFields, whyAt, whyByHand } from "./mcp-checks.ts";
import type { guardAnswer, Managed } from "./mcp-client-calls.ts";
import { accessForPage, revisionOf } from "./mcp-grant-state.ts";
import { guardCovers, guardGlob } from "./mcp-guard.ts";
import { inventory } from "./mcp-inventory.ts";
import { labelOf, ofService, stateOf } from "./mcp-names.ts";
import { templateProblem } from "./mcp-oauth.ts";

/** One account as the page draws it. */
interface Shown extends Partial<typeof McpProof.Type> {
  readonly access?: typeof McpAccess.Type;
  readonly label: string;
  readonly title?: string;
  readonly server: string;
  readonly by: "connect" | "hand" | "conflict";
  readonly state: McpAccountState;
  readonly removal_incomplete?: typeof McpRemovalStep.Type;
}

/**
 * Who an entry is: added here, set up by hand, or added here with a hand-made entry on its name.
 * While mcp-client does not say which entries it keeps for connect (`known`), connect's own record
 * says it.
 */
const byOf = (
  mine: Managed | undefined,
  record: KeptMcpAccountRecord | undefined,
  listed: boolean,
  known: boolean
): Shown["by"] => {
  if (mine?.conflict === true) {
    return "conflict";
  }
  return mine !== undefined || (record !== undefined && !(listed && known))
    ? "connect"
    : "hand";
};

/** One service's accounts: those connect added, and those set up by hand in mcp-client. */
export const accountsOf = (
  service: McpService,
  ids: readonly string[],
  records: readonly KeptMcpAccountRecord[],
  listed: Option.Option<ReadonlyMap<string, string>>,
  managed: readonly Managed[] | undefined
): Shown[] => {
  const kept = managed ?? [];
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
          Option.exists(listed, (servers) => servers.has(name)),
          managed !== undefined
        ),
        label: record?.label ?? labelOf(name, service.id),
        server: name,
        state: Option.match(listed, {
          onNone: (): McpAccountState => "unknown",
          onSome: (servers) => {
            if (mine?.stale !== true || mine.conflict) {
              return stateOf(servers.get(name));
            }
            return interruptedPut(record, mine) ||
              service.auth.scopes === undefined
              ? "remove_and_add"
              : "sign_in_again";
          },
        }),
      };
      // An entry set up by hand is not the account the person named.
      const named =
        shown.by === "hand" || record?.title === undefined
          ? shown
          : { ...shown, title: record.title };
      const withRemoval =
        shown.by !== "connect" || record?.removing === undefined
          ? named
          : { ...named, removal_incomplete: record.removing };
      return record?.grant === undefined
        ? withRemoval
        : {
            ...withRemoval,
            access: { state: "unknown", revision: revisionOf(record) },
          };
    });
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
    const ids = yield* serviceIds;
    // Before the list, so what is kept is never of a later session than the one listed.
    const checks = new Map(
      (yield* mcpChecks.list).map((check) => [check.server, check] as const)
    );
    const {
      absent,
      listed,
      snapshot,
      guard,
      records,
      reach,
      manual,
      conflicts,
      seen,
    } = yield* inventory;
    const rows = [];
    const blocked = [];
    for (const service of declared) {
      const problem = templateProblem(
        service.id,
        entryOf(service),
        snapshot?.templates
      );
      const issue = problem === "changed" ? "not_managing" : problem;
      const local = records.filter((record) => record.service === service.id);
      const shown = accountsOf(
        service,
        ids,
        local,
        listed,
        snapshot?.servers
      ).map((row): Shown =>
        conflicts.has(row.server)
          ? { ...row, by: "conflict", state: "unknown" }
          : {
              ...row,
              ...(row.by === "connect" &&
                proofFields(
                  checks.get(row.server),
                  seen(row.server, row.state),
                  whyAt(service)
                )),
            }
      );
      // Bound the entire batch. Slow binding reads must leave sign-in and Stop available.
      const checked = yield* Effect.forEach(
        shown,
        (row) =>
          Effect.gen(function* withAccess() {
            const record = local.find(({ server }) => server === row.server);
            if (
              !record ||
              !snapshot ||
              row.by !== "connect" ||
              row.state !== "connected"
            ) {
              return row;
            }
            const access = yield* accessForPage(service, record, snapshot);
            return access === undefined ? row : { ...row, access };
          }),
        { concurrency: 4 }
      ).pipe(Effect.timeoutOption(STOCK_READ_TIMEOUT_MS));
      const row = {
        accounts: Option.getOrElse(checked, () => shown),
        guard: guardOf(guard, service.id),
        guard_glob: guardGlob(service.id),
        mcp_client: reach === "ready" ? (issue ?? reach) : reach,
        service: service.id,
      };
      rows.push(row);
      if (row.guard !== "ready" || row.mcp_client !== "ready") {
        blocked.push(Struct.omit(row, ["accounts"]));
      }
    }
    const held = [...manual.values()].flatMap(({ row }) =>
      row.blocked === undefined
        ? []
        : [{ server: row.server, why: row.blocked }]
    );
    // The page says only that something can't be connected or checked here. Why is on this event.
    if (blocked.length + held.length > 0) {
      (yield* EvlogLogger).set({
        connect: { mcp_blocked: blocked, mcp_manual_blocked: held },
      });
    }
    return {
      services: rows,
      manual_status:
        Option.isSome(listed) || (absent && declared.length === 0)
          ? ("ready" as const)
          : ("cant_check" as const),
      manual: [...manual.values()]
        .map(({ row }) => ({
          ...row,
          ...proofFields(
            checks.get(row.server),
            seen(row.server, row.state),
            whyByHand(row.auth)
          ),
        }))
        .toSorted((a, b) => a.server.localeCompare(b.server)),
    };
  })
);
