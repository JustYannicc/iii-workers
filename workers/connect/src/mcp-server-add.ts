import { randomUUID } from "node:crypto";

import { Effect, Option, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { guardHold } from "./callees.ts";
import { McpFingerprint, mcpServersAdd } from "./contracts.ts";
import { mcpAccounts } from "./mcp-account-records.ts";
import { approve, guardAnswer, validated } from "./mcp-client-calls.ts";
import {
  checkService,
  proposalFrom,
  retire,
  takenAddresses,
} from "./mcp-proposals.ts";
import { refusal, resolveServer, serverAddress } from "./mcp-server-address.ts";
import {
  entryFor,
  settingsId,
  stillHere,
  writeEntry,
} from "./mcp-server-entry.ts";
import { nameFor } from "./mcp-server-name.ts";
import {
  changeEntry,
  onePress,
  registry,
  tellConnections,
  updateRegistry,
} from "./mcp-server-records.ts";
import type { Added, Registry } from "./mcp-server-records.ts";
import { release, takeBack } from "./mcp-server-remove.ts";
import {
  canHold,
  holds,
  meetsPolicy,
  missingRevision,
  sameEntry,
} from "./mcp-server-rows.ts";
import type { View } from "./mcp-server-rows.ts";
import {
  clientView,
  startSession,
  waitForEntry,
} from "./mcp-server-session.ts";
import { Operator } from "./operator.ts";

const hold = Effect.fn("connect.holdMcpServer")(function* hold(server: string) {
  const answer = yield* call(guardHold, { server }).pipe(
    Effect.mapError((error) =>
      refusal(error._tag === "CallFailed" ? "guard_missing" : "guard_refused")
    )
  );
  if (answer.server !== server) {
    return yield* refusal("guard_refused");
  }
});

const reserve = Effect.fn("connect.reserveMcpServer")(function* reserve(
  server: string,
  host: string,
  active: Added,
  proposal: string | undefined
) {
  const { before, after } = yield* updateRegistry((book) => {
    const prior = book.names[server];
    if (
      prior?.active ||
      (prior && prior.host !== host) ||
      (proposal !== undefined &&
        proposalFrom(book, proposal)?.address !== active.address)
    ) {
      return book;
    }
    return { ...book, names: { ...book.names, [server]: { host, active } } };
  });
  if (before === after) {
    return yield* refusal("changed");
  }
});

const complete = Effect.fn("connect.completeMcpServer")(function* complete(
  server: string,
  active: Added,
  console: string | undefined
) {
  const { view } = yield* waitForEntry(server, active, "loaded");
  if (
    !meetsPolicy((yield* Operator).mcpAdd, view) ||
    !(yield* stillHere(server, active))
  ) {
    return yield* refusal("changed");
  }
  const guard = Option.getOrUndefined(yield* guardAnswer);
  if (!holds(guard, server)) {
    return yield* refusal("guard_missing");
  }
  yield* approve(server, active.fingerprint).pipe(
    Effect.mapError(() => refusal("cant_check"))
  );
  return yield* startSession(server, active, console);
});

const resume = Effect.fn("connect.resumeMcpServer")(function* resume(
  view: View,
  book: Registry,
  address: string,
  console: string | undefined
) {
  const [entry, duplicate] = view.servers.filter(
    ({ target }) => target === address
  );
  const active = entry && book.names[entry.name]?.active;
  if (
    !entry ||
    duplicate ||
    !active ||
    active.removing !== undefined ||
    !sameEntry(entry, active) ||
    entry.state !== "unapproved" ||
    !(yield* stillHere(entry.name, active))
  ) {
    return yield* refusal("already_there");
  }
  const fp = yield* validated(entry.name, entryFor(address, active.mark)).pipe(
    Effect.mapError(() => refusal("cant_check"))
  );
  if (fp !== active.fingerprint) {
    return yield* refusal("changed");
  }
  yield* hold(entry.name);
  return yield* complete(entry.name, active, console).pipe(
    Effect.mapError(() => refusal("incomplete"))
  );
});

const checkedPress = Effect.fn("connect.checkedServerPress")(
  function* checkedPress(input: typeof mcpServersAdd.input.Type) {
    const mode = (yield* Operator).mcpAdd;
    const view = yield* clientView.pipe(
      Effect.mapError(() => refusal(mode === "on" ? "cant_check" : "not_yet"))
    );
    if (!meetsPolicy(mode, view)) {
      return yield* refusal("not_yet");
    }
    const book = yield* registry;
    const proposed =
      input.proposal === undefined
        ? undefined
        : proposalFrom(book, input.proposal);
    const given =
      input.proposal === undefined ? input.address : proposed?.address;
    if (
      given === undefined ||
      (input.proposal !== undefined && input.address !== undefined)
    ) {
      return yield* refusal("changed");
    }
    const { address, host } = yield* serverAddress(
      given,
      proposed !== undefined
    );
    if (proposed && (proposed.host !== host || proposed.address !== address)) {
      return yield* refusal("changed");
    }
    const registered = yield* checkService(host);
    const status = Option.getOrUndefined(yield* guardAnswer);
    if (!canHold(status)) {
      return yield* refusal("guard_missing");
    }
    return { address, host, proposed, status, book, view, registered };
  }
);

const availableName = Effect.fn("connect.availableServerName")(
  function* availableName(
    host: string,
    book: Registry,
    view: View,
    registered: Effect.Success<ReturnType<typeof checkService>>,
    held: readonly string[]
  ) {
    const server = nameFor(host, book);
    const prior = book.names[server];
    if (
      !server ||
      (prior && prior.host !== host) ||
      held.includes(server) ||
      view.servers.some(({ name }) => name === server) ||
      registered.some(
        ({ auth, id }) =>
          (auth.type === "mcp" && auth.server === server) ||
          (auth.type === "mcp_client" &&
            (server === id || server.startsWith(`${id}-`)))
      ) ||
      (yield* mcpAccounts.read(server))._tag !== "absent"
    ) {
      return yield* refusal("name_taken");
    }
    return server;
  }
);

export const mcpServersAddLive = implement(mcpServersAdd, (input) =>
  onePress(
    Effect.gen(function* add() {
      const { address, host, proposed, status, book, view, registered } =
        yield* checkedPress(input);
      yield* resolveServer(address);
      if (takenAddresses(view).has(address)) {
        if (proposed) {
          return yield* refusal("already_there");
        }
        return yield* resume(view, book, address, input.console);
      }
      if (
        Object.values(book.names).some(
          ({ active }) => active?.address === address
        )
      ) {
        return yield* refusal("incomplete");
      }
      const server = yield* availableName(
        host,
        book,
        view,
        registered,
        status?.held_servers ?? []
      );
      const mark = randomUUID();
      const fingerprint = yield* validated(
        server,
        entryFor(address, mark)
      ).pipe(Effect.mapError(() => refusal("cant_check")));
      if (!Schema.is(McpFingerprint)(fingerprint)) {
        return yield* refusal("cant_check");
      }
      const active = {
        address,
        fingerprint,
        mark,
        configuration: yield* settingsId,
      };
      yield* reserve(server, host, active, input.proposal);
      const held = yield* Effect.result(hold(server));
      if (held._tag === "Failure") {
        // A lost answer can still have installed the hold. Release is idempotent.
        if (
          held.failure.code === "guard_missing" &&
          (yield* Effect.result(release(server)))._tag === "Failure"
        ) {
          yield* tellConnections;
          return yield* refusal("incomplete");
        }
        yield* changeEntry(server, active, missingRevision(active));
        return yield* held.failure;
      }
      let sent = false;
      const result = yield* Effect.result(
        Effect.gen(function* addHeld() {
          yield* writeEntry(server, active, true, () => {
            sent = true;
          });
          yield* retire(new Set([address]));
          return yield* complete(server, active, input.console);
        })
      );
      if (result._tag === "Failure") {
        const revision = missingRevision(active);
        const undone = yield* Effect.result(
          sent
            ? takeBack(server, active, revision)
            : release(server).pipe(
                Effect.andThen(changeEntry(server, active, revision))
              )
        );
        yield* tellConnections;
        return yield* refusal(
          undone._tag === "Success" ? "not_added" : "incomplete"
        );
      }
      (yield* EvlogLogger).set({ connect: { mcp_step: result.success.next } });
      yield* tellConnections;
      return result.success;
    })
  )
);
