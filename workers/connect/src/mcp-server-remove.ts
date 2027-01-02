// Never remove by name alone. The client binds sign-out to the live fingerprint,
// and the settings writer compares the entire saved entry, including its marker.
import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { guardRelease, mcpLoginSignOut } from "./callees.ts";
import { mcpServersRemove } from "./contracts.ts";
import { mcpForget } from "./mcp-checks.ts";
import { inventory } from "./mcp-inventory.ts";
import { retire } from "./mcp-proposals.ts";
import { refusal } from "./mcp-server-address.ts";
import { stillHere, writeEntry } from "./mcp-server-entry.ts";
import {
  changeEntry,
  onePress,
  registry,
  tellConnections,
} from "./mcp-server-records.ts";
import type { Added } from "./mcp-server-records.ts";
import { missingRevision } from "./mcp-server-rows.ts";
import {
  clientView,
  manualInput,
  matching,
  waitForEntry,
} from "./mcp-server-session.ts";

export const release = Effect.fn("connect.releaseMcpServer")(function* release(
  server: string
) {
  const answer = yield* call(guardRelease, { server }).pipe(
    Effect.mapError(() => refusal("guard_refused"))
  );
  if (answer.server !== server) {
    return yield* refusal("guard_refused");
  }
});

export const takeBack = Effect.fn("connect.takeBackServer")(function* takeBack(
  server: string,
  active: Added,
  revision: string
) {
  const present = yield* stillHere(server, active);
  const entry = yield* matching(yield* clientView, server, active);
  if (present) {
    if (entry?.approved === true) {
      const result = yield* call(
        mcpLoginSignOut,
        manualInput(server, active)
      ).pipe(Effect.mapError(() => refusal("cant_check")));
      if (result.state !== "needs_login") {
        return yield* refusal("cant_check");
      }
    }
    yield* retire(new Set([active.address]));
    yield* writeEntry(server, active, false);
  }
  // Removing the entry makes the client clear its approval. It has no separate
  // revoke call. Keep the guard in place until the client has stopped serving it.
  yield* waitForEntry(server, active, "gone");
  if (yield* stillHere(server, active)) {
    return yield* refusal("changed");
  }
  yield* mcpForget(server);
  yield* release(server);
  yield* changeEntry(server, active, revision);
});

export const mcpServersRemoveLive = implement(
  mcpServersRemove,
  ({ server, revision }) =>
    onePress(
      Effect.gen(function* remove() {
        const record = (yield* registry).names[server];
        const active = record?.active;
        if (!active) {
          if (record?.removed === revision) {
            return { removed: true as const };
          }
          return yield* refusal("changed");
        }
        const { view, manual } = yield* inventory;
        if (!view) {
          return yield* refusal("cant_check");
        }
        const entry = yield* matching(view, server, active);
        const shown = entry
          ? manual.get(server)?.row.revision
          : missingRevision(active);
        if (shown !== revision && active.removing !== revision) {
          return yield* refusal("changed");
        }
        yield* stillHere(server, active);
        const marked = { ...active, removing: revision };
        yield* changeEntry(server, marked);
        yield* takeBack(server, marked, revision).pipe(
          Effect.mapError(() => refusal("incomplete")),
          Effect.ensuring(tellConnections)
        );
        (yield* EvlogLogger).set({ connect: { mcp_step: "removed" } });
        return { removed: true as const };
      })
    )
);
