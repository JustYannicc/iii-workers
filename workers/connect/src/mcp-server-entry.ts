// The only writer of mcp-client's settings. Replace this with a one-entry API
// when the client offers one. configuration::set has no compare-and-set.
import { isDeepStrictEqual } from "node:util";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";

import {
  configurationGet,
  configurationSet,
  mcpConfigurationId,
} from "./callees.ts";
import type { SuggestedEntry } from "./callees.ts";
import { hrefOf, refusal } from "./mcp-server-address.ts";
import type { Added } from "./mcp-server-records.ts";

const dictionary = Schema.is(Schema.Record(Schema.String, Schema.Json));
const urlOf = Schema.is(Schema.Struct({ url: Schema.String }));
const unavailable = () => refusal("cant_check");

export const settingsId = call(mcpConfigurationId, {}).pipe(
  Effect.mapError(unavailable),
  Effect.filterOrFail(({ id }) => id.trim() !== "", unavailable),
  Effect.map(({ id }) => id)
);

export const entryFor = (
  address: string,
  mark: string
): typeof SuggestedEntry.Type => ({
  type: "http",
  url: address,
  "x-connect-id": mark,
});

const read = Effect.fn("connect.readServerSettings")(function* read(
  id: string
) {
  const answer = yield* call(configurationGet, { id, raw: true }).pipe(
    Effect.mapError(unavailable)
  );
  const root = answer.value;
  if (answer.id !== id || !dictionary(root)) {
    return yield* unavailable();
  }
  const servers: unknown = root.mcpServers === undefined ? {} : root.mcpServers;
  if (!dictionary(servers)) {
    return yield* unavailable();
  }
  return { root, servers };
});

const checked = Effect.fn("connect.checkedEntry")(function* checked(
  server: string,
  active: Added
) {
  const id = yield* settingsId;
  if (id !== active.configuration) {
    return yield* refusal("changed");
  }
  const { root, servers } = yield* read(id);
  const entry = servers[server];
  if (
    entry !== undefined &&
    !isDeepStrictEqual(entry, entryFor(active.address, active.mark))
  ) {
    return yield* refusal("changed");
  }
  return { root, servers, present: entry !== undefined };
});

export const stillHere = (server: string, active: Added) =>
  checked(server, active).pipe(Effect.map(({ present }) => present));

/** Rebase on an intervening edit, before or after our write. Never restore an old
 * snapshot. An edit between the final read and set is undetectable by this API.
 */
export const writeEntry = Effect.fn("connect.writeServerEntry")(
  function* writeEntry(
    server: string,
    active: Added,
    add: boolean,
    // The caller must distinguish a refused read from a write whose answer was lost.
    beforeSend?: () => void
  ) {
    const { configuration: id, address, mark } = active;
    for (let n = 0; n < 4; n += 1) {
      const { root, servers, present } = yield* checked(server, active);
      if (
        add &&
        Object.entries(servers).some(
          ([name, entry]) =>
            name !== server && urlOf(entry) && hrefOf(entry.url) === address
        )
      ) {
        return yield* refusal("already_there");
      }
      if (present === add) {
        return;
      }
      const next = add
        ? { ...servers, [server]: entryFor(address, mark) }
        : Object.fromEntries(
            Object.entries(servers).filter(([name]) => name !== server)
          );
      const value = { ...root, mcpServers: next };
      if (!isDeepStrictEqual((yield* read(id)).root, root)) {
        continue;
      }
      beforeSend?.();
      yield* call(configurationSet, { id, value }).pipe(
        Effect.mapError(unavailable)
      );
      if (isDeepStrictEqual((yield* read(id)).root, value)) {
        return;
      }
    }
    return yield* refusal("changed");
  }
);
