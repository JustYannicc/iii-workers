// One compare-and-set covers both proposal limits. A name outlives its entry so a
// later server cannot inherit decisions made about another host's tools.
import { Effect, Option, Schema, Semaphore } from "effect";
import { call, raise } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { mcpAccountsChanged, McpServerProposal } from "./contracts.ts";
import { refusal } from "./mcp-server-address.ts";

const AddedEntry = Schema.Struct({
  address: Schema.String,
  fingerprint: Schema.String,
  configuration: Schema.String,
  mark: Schema.String,
  removing: Schema.optionalKey(Schema.String),
});
export type Added = typeof AddedEntry.Type;

const KeptProposal = Schema.Struct({
  ...McpServerProposal.fields,
  agent: Schema.String,
});
const ServerRegistry = Schema.Struct({
  open: Schema.Array(KeptProposal),
  dismissed: Schema.Record(Schema.String, Schema.Finite),
  names: Schema.Record(
    Schema.String,
    Schema.Struct({
      host: Schema.String,
      active: Schema.optionalKey(AddedEntry),
      removed: Schema.optionalKey(Schema.String),
    })
  ),
});
export type Registry = typeof ServerRegistry.Type;
const slot = { scope: "connect.mcp-servers", key: "registry" };
const decode = Schema.decodeUnknownOption(ServerRegistry);
const empty: Registry = { open: [], dismissed: {}, names: {} };

const read = Effect.gen(function* read() {
  const raw = yield* call(stateGet, slot).pipe(
    Effect.mapError(() => refusal("cant_check"))
  );
  if (raw === null || raw === undefined) {
    return { raw: undefined, book: empty };
  }
  const decoded = decode(raw);
  if (Option.isNone(decoded)) {
    return yield* refusal("cant_check");
  }
  return { raw, book: decoded.value };
});

export const registry = read.pipe(Effect.map(({ book }) => book));

export const updateRegistry = Effect.fn("connect.updateMcpServers")(
  function* updateRegistry(change: (book: Registry) => Registry) {
    for (let n = 0; n < 16; n += 1) {
      const { raw, book } = yield* read;
      const value = change(book);
      if (value === book) {
        return { before: book, after: book };
      }
      const { swapped } = yield* call(stateSwap, {
        ...slot,
        expected: raw,
        value,
      }).pipe(Effect.mapError(() => refusal("cant_check")));
      if (swapped) {
        return { before: book, after: value };
      }
    }
    return yield* refusal("changed");
  }
);

// The engine has one Connect. Serialize page presses through the whole settings
// change, including cleanup. Proposals need no lock and never wait on a login.
export const onePress = Semaphore.makeUnsafe(1).withPermits(1);
export const tellConnections = raise(mcpAccountsChanged, {}).pipe(
  Effect.ignore
);

export const changeEntry = (server: string, active: Added, removing?: string) =>
  updateRegistry((book) => {
    const name = book.names[server];
    if (name?.active?.mark !== active.mark) {
      return book;
    }
    return {
      ...book,
      names: {
        ...book.names,
        [server]:
          removing === undefined
            ? { host: name.host, active }
            : { host: name.host, removed: removing },
      },
    };
  }).pipe(
    Effect.filterOrFail(
      ({ before, after }) => before !== after,
      () => refusal("changed")
    )
  );
