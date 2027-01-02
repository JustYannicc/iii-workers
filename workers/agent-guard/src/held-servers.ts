// Connect may ask the guard to hold the tools of one server. The gate goes first on a hold
// and last on a release, so an interrupted change can leave an extra question at the gate.
import { Effect, Ref, Schema } from "effect";
import type { Semaphore } from "effect";
import { call, EvlogLogger, implement, knownCaller } from "iii-effect";

import { setClass, setServer } from "./classes.ts";
import type { ClassesRef } from "./classes.ts";
import { holdServer, releaseServer, ServerNotHeld } from "./contracts.ts";
import { decodeEntry, decodeFloor, readGate, setEntry } from "./gate.ts";
import { namedAlready, toolServer, validServer } from "./mcp-names.ts";
import { forbiddenHoldList, settings } from "./settings.ts";

const unavailable = (reason: string) =>
  new ServerNotHeld({ code: "gate_unavailable", reason });

/** Who asks, for what, and what the guard remembers of it. */
const asked = (classes: ClassesRef, server: string) =>
  Effect.gen(function* checkServer() {
    const caller = yield* knownCaller;
    if (caller.recognition !== "recognised" || caller.name !== "connect") {
      return yield* new ServerNotHeld({
        code: "not_connect",
        reason: "Only Connect can hold or release an MCP server.",
      });
    }
    if (!validServer(server)) {
      return yield* new ServerNotHeld({
        code: "name_invalid",
        reason: "Give one exact MCP server name of up to 24 characters.",
      });
    }
    const { servers } = yield* Ref.get(classes);
    if (servers === undefined || !(yield* settings.loaded)) {
      return yield* unavailable(
        "The guard has not read its settings and choices yet."
      );
    }
    return servers.get(server);
  });

const namedInSettings = () =>
  new ServerNotHeld({
    code: "named_already",
    reason: "The guard's settings already cover that server or service.",
  });

/**
 * The person's reads and asks for single tools go with the hold: a server added again under the
 * name starts without them. A never stays, since it only refuses.
 */
const forgetChoices = (classes: ClassesRef, server: string) =>
  Effect.gen(function* forget() {
    const { functions } = yield* Ref.get(classes);
    const opened = [...functions].filter(
      ([key, { cls, worker }]) =>
        cls !== "never" &&
        toolServer({ function_id: key.slice(key.indexOf("/") + 1), worker }) ===
          server
    );
    yield* Effect.forEach(
      opened,
      ([key]) => setClass(classes, key, undefined),
      {
        discard: true,
      }
    );
  });

const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.String));
const unreadable = () =>
  unavailable("The gate's stored lists could not be read. Nothing changed.");

const failed = (hold: boolean) =>
  unavailable(
    hold
      ? "The gate could not save its lists. The server is not held."
      : "The guard released the server, but the gate may still ask about its tools."
  );

/** Read and validate every list before either write, including on release. */
const changeInGate = (
  server: string,
  lists: readonly string[],
  hold: boolean
) =>
  Effect.gen(function* prepare() {
    const pattern = `mcp::${server}::*`;
    // Read once before changing state, then start each write from a fresh copy.
    const read = Effect.gen(function* readLists() {
      const { id, value } = yield* readGate.pipe(Effect.mapError(unreadable));
      const entry = decodeEntry(value);
      if (entry._tag === "None" || decodeFloor(value)._tag === "None") {
        return yield* unreadable();
      }
      const next = { ...entry.value };
      const changed: string[] = [];
      for (const list of new Set(lists)) {
        const decoded = decodeList(next[list] ?? []);
        if (decoded._tag === "None") {
          return yield* unreadable();
        }
        const current = decoded.value;
        const index = current.indexOf(pattern);
        if (hold ? index === -1 : index !== -1) {
          next[list] = hold
            ? [...current, pattern]
            : current.toSpliced(index, 1);
          changed.push(list);
        }
      }
      return { id, value: next, changed };
    });
    yield* read;
    const write = Effect.gen(function* save() {
      const ours = new Set<string>();
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const { id, value, changed } = yield* read;
        if (changed.length === 0) {
          return [...ours];
        }
        yield* call(setEntry, { id, value });
        for (const list of changed) {
          ours.add(list);
        }
        const after = yield* read;
        if (after.changed.length === 0) {
          return [...ours];
        }
      }
      return yield* failed(hold);
    }).pipe(Effect.mapError(() => failed(hold)));
    return { write };
  });

export const holdServerLive = (
  classes: ClassesRef,
  lock: Semaphore.Semaphore
) =>
  implement(holdServer, ({ server }) =>
    Effect.gen(function* hold() {
      const previous = yield* asked(classes, server);
      const definition = yield* settings.get;
      if (namedAlready(server, definition)) {
        return yield* namedInSettings();
      }
      const log = yield* EvlogLogger;
      if (definition.holdServersAlsoIn.some(forbiddenHoldList)) {
        return yield* unavailable(
          "The guard cannot hold a server in rules or never. Nothing changed."
        );
      }
      const held = previous !== undefined;
      log.set({ guard: { server, already_held: held } });
      // Again on a server that is held: a pattern the gate lost meanwhile is put back.
      const gate = yield* changeInGate(
        server,
        ["always_ask", ...definition.holdServersAlsoIn],
        true
      );
      const changed = yield* gate.write;
      if (held && changed.length === 0) {
        return { server, held: true as const, added_to_gate: false };
      }
      const ours = [...new Set([...(previous ?? []), ...changed])];
      yield* setServer(classes, server, ours).pipe(
        // State may have stored the record and lost the answer. Don't let a restart revive it.
        Effect.catch(() =>
          setServer(classes, server, undefined).pipe(
            Effect.mapError(() =>
              unavailable(
                "The guard could not confirm or undo the hold. Check the server before trying again."
              )
            ),
            Effect.andThen(
              Effect.fail(
                unavailable(
                  "The guard could not save the hold. The server is not held, but the gate may still ask about its tools."
                )
              )
            )
          )
        )
      );
      const added = changed.length > 0;
      log.set({ guard: { added_to_gate: added } });
      return { server, held: true as const, added_to_gate: added };
    }).pipe(lock.withPermits(1))
  );

export const releaseServerLive = (
  classes: ClassesRef,
  lock: Semaphore.Semaphore
) =>
  implement(releaseServer, ({ server }) =>
    Effect.gen(function* release() {
      const added = yield* asked(classes, server);
      // A hold made before the settings named the server can still be taken back.
      if (added === undefined && namedAlready(server, yield* settings.get)) {
        return yield* namedInSettings();
      }
      (yield* EvlogLogger).set({
        guard: { server, held: added !== undefined },
      });
      if (added !== undefined) {
        const gate = yield* changeInGate(server, added, false);
        // The choices first: stopped halfway, the server is still held.
        yield* forgetChoices(classes, server).pipe(
          Effect.andThen(setServer(classes, server, undefined)),
          Effect.mapError(() =>
            unavailable(
              "The guard could not release the server. The gate's lists are unchanged."
            )
          )
        );
        yield* gate.write;
      }
      return { server, held: false as const };
    }).pipe(lock.withPermits(1))
  );
