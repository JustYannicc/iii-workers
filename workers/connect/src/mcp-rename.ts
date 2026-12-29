// Rename on an MCP server's account: the name the page shows for it, kept on connect's own record.
// Its label, its entry in mcp-client and its sign-in stay as they are, so mcp-client need not even
// answer: what it lists only tells which titles the page shows now.
import { Effect, Option, Struct } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { mcpAccountsRename } from "./contracts.ts";
import { mcpAccounts, mcpService, serviceIds } from "./mcp-account-records.ts";
import { accountsOf } from "./mcp-account-rows.ts";
import { refused } from "./mcp-client-calls.ts";
import { inventory } from "./mcp-inventory.ts";
import { serverName } from "./mcp-names.ts";
import { whyNotTitle } from "./mcp-titles.ts";

export const mcpAccountsRenameLive = implement(
  mcpAccountsRename,
  ({ label, service: id, title }) =>
    Effect.gen(function* renameAccount() {
      const log = yield* EvlogLogger;
      const service = yield* mcpService(id);
      log.set({ connect: { mcp_account: label, service: service.id } });
      const { listed, records, snapshot } = yield* inventory;
      const rows = accountsOf(
        service,
        yield* serviceIds,
        records.filter((record) => record.service === service.id),
        listed,
        snapshot?.servers
      );
      if (!rows.some((row) => row.label === label && row.by === "connect")) {
        return yield* refused("not_connects");
      }
      const problem =
        title === undefined
          ? undefined
          : whyNotTitle(service.name, rows, label, title);
      if (problem !== undefined) {
        return yield* refused(problem);
      }
      const renamed = yield* mcpAccounts.modify(
        serverName(service.id, label),
        (record) =>
          Option.some(
            title === undefined
              ? Struct.omit(record, ["title"])
              : { ...record, title }
          )
      );
      log.set({ connect: { renamed: Option.isSome(renamed) } });
      if (Option.isNone(renamed)) {
        return yield* refused("not_connects");
      }
      return { renamed: true as const };
    })
);
