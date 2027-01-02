// Read one snapshot for both kinds of account.
import { Effect, Option, Struct } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { mcpAccountsList } from "./contracts.ts";
import type {
  McpAccountState,
  McpAgents,
  McpProof,
  McpRemovalStep,
} from "./contracts.ts";
import {
  entryOf,
  findManaged,
  interruptedPut,
  mcpServices,
  serviceIdsOf,
} from "./mcp-account-records.ts";
import type {
  KeptMcpAccountRecord,
  McpService,
} from "./mcp-account-records.ts";
import { mcpChecks, proofFields, whyAt, whyByHand } from "./mcp-checks.ts";
import type { guardAnswer, Managed } from "./mcp-client-calls.ts";
import { agentsMay, guardCovers, guardGlob } from "./mcp-guard.ts";
import { inventory } from "./mcp-inventory.ts";
import { labelOf, ofService, stateOf } from "./mcp-names.ts";
import { templateProblem } from "./mcp-oauth.ts";
import { serverRows } from "./mcp-server-rows.ts";

/** One account as the page draws it. */
interface Shown extends Partial<typeof McpProof.Type> {
  readonly agents?: McpAgents;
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
      return shown.by !== "connect" || record?.removing === undefined
        ? named
        : { ...named, removal_incomplete: record.removing };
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
    // Before the list, so what is kept is never of a later session than the one listed.
    const checks = new Map(
      (yield* mcpChecks.list).map((check) => [check.server, check] as const)
    );
    const found = yield* inventory;
    const { rows: servers, ...suggestions } = yield* serverRows(found);
    const {
      absent,
      listed,
      snapshot,
      guard,
      records,
      registered,
      reach,
      manual,
      conflicts,
      seen,
    } = found;
    const declared = yield* mcpServices(registered);
    const ids = yield* serviceIdsOf(registered);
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
      const accounts = accountsOf(
        service,
        ids,
        local,
        listed,
        snapshot?.servers
      ).map((row): Shown => {
        if (conflicts.has(row.server)) {
          return { ...row, by: "conflict", state: "unknown" };
        }
        if (row.by !== "connect") {
          return row;
        }
        const agents =
          reach === "cant_check" || Option.isNone(guard)
            ? undefined
            : agentsMay(guard.value, row.server);
        return {
          ...row,
          ...(agents !== undefined && { agents }),
          ...proofFields(
            checks.get(row.server),
            seen(row.server, row.state),
            whyAt(service)
          ),
        };
      });
      const row = {
        accounts,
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
    const held = [...manual.values()].flatMap(({ held: why, row }) =>
      why === undefined ? [] : [{ server: row.server, why }]
    );
    // The page says only that something can't be connected or checked here. Why is on this event.
    if (blocked.length + held.length > 0) {
      (yield* EvlogLogger).set({
        connect: { mcp_blocked: blocked, mcp_manual_blocked: held },
      });
    }
    return {
      ...suggestions,
      services: rows,
      manual_status:
        Option.isSome(listed) || (absent && declared.length === 0)
          ? ("ready" as const)
          : ("cant_check" as const),
      manual: [...servers.values()]
        .map((row) => ({
          ...row,
          // Another worker's can't be asked, so a proof from its last connect would only grow old.
          ...(row.owner === undefined &&
            proofFields(
              checks.get(row.server),
              seen(row.server, row.state),
              whyByHand(row.auth)
            )),
        }))
        .toSorted((a, b) => a.server.localeCompare(b.server)),
    };
  })
);
