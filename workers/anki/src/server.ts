// Anki's own sync server (`python -m anki.syncserver`, shipped in the anki package), run by the
// worker when the serve setting is on, so Anki on a phone and a computer sync with the same place
// the worker's collection does. One user, the sync account, at the address the account names;
// its data is under <ANKI_FOLDER>/server, apart from the worker's collection.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { lookup } from "node:dns/promises";
import path from "node:path";

import { Context, Effect, Layer } from "effect";
import type { IIIWorker } from "iii-effect";

import { machine, pythonCommand, readAccount } from "./machine.ts";
import type { Account, Machine } from "./machine.ts";
import { settings } from "./settings.ts";

export interface ServerState {
  readonly running: boolean;
  readonly address: string | null;
  readonly problem: string | null;
}

export class SyncServer extends Context.Service<
  SyncServer,
  {
    /** Starts, restarts or stops the server to match the settings; cheap when nothing changed. */
    readonly ensure: Effect.Effect<ServerState>;
  }
>()("anki/SyncServer") {}

/** What the running server was started with; a change restarts it. No password: a hash. */
const keyOf = (current: Machine, account: Account) =>
  JSON.stringify([
    current.python,
    current.folder,
    current.serveListen,
    account.fingerprint,
  ]);

/**
 * ANKI_SERVE_LISTEN as a host and a port: `127.0.0.1:27701`, or `[::1]:27701` with an IPv6 host in
 * brackets. undefined when it is not that: a value set but unreadable must stop the server, never
 * let it fall back to the account's address in plain HTTP.
 */
export const listenOf = (
  value: string
): { readonly host: string; readonly port: number } | undefined => {
  const match =
    /^(?:\[(?<v6>[^\]]+)\]|(?<host>[^:[\]]+)):(?<port>\d{1,5})$/u.exec(value);
  const port = Number(match?.groups?.port);
  const host = match?.groups?.v6 ?? match?.groups?.host;
  if (host === undefined || !(port >= 1 && port <= 65_535)) {
    return undefined;
  }
  return { host, port };
};

export const syncServerLive = Layer.effect(
  SyncServer,
  Effect.gen(function* syncServer() {
    const context = yield* Effect.context<
      IIIWorker | Effect.Services<typeof settings.get>
    >();
    let child: ChildProcess | undefined;
    let key: string | undefined;
    let problem: string | null = null;
    let address: string | null = null;

    // Waits for the old server to go, so a new one never finds its port still taken.
    const halt = Effect.callback<undefined>((resume) => {
      const stopping = child;
      child = undefined;
      key = undefined;
      if (stopping === undefined || stopping.exitCode !== null) {
        resume(Effect.succeed(undefined));
        return;
      }
      const killer = setTimeout(() => {
        stopping.kill("SIGKILL");
      }, 10_000);
      stopping.once("exit", () => {
        clearTimeout(killer);
        resume(Effect.succeed(undefined));
      });
      stopping.kill("SIGTERM");
    });
    yield* Effect.addFinalizer(() => halt);

    const launch = (
      current: Machine,
      account: Account,
      listen: { readonly host: string; readonly port: number },
      next: string
    ) =>
      Effect.sync(() => {
        const [command, args] = pythonCommand(current.python, [
          "-m",
          "anki.syncserver",
        ]);
        const started = spawn(command, args, {
          env: {
            ...process.env,
            SYNC_BASE: path.join(current.folder, "server"),
            SYNC_HOST: listen.host,
            SYNC_PORT: String(listen.port),
            SYNC_USER1: `${account.username}:${account.password}`,
          },
          stdio: ["ignore", "inherit", "inherit"],
        });
        started.on("error", (failure: NodeJS.ErrnoException) => {
          problem = `the sync server could not start (${failure.code ?? "error"})`;
          // Node may not report an exit after a failed start: try again at the next tick.
          if (child === started) {
            child = undefined;
            key = undefined;
          }
        });
        // The last problem stays reported until a server is running again.
        started.on("spawn", () => {
          problem = null;
        });
        started.on("exit", (code) => {
          if (child === started) {
            problem = `the sync server stopped (exit ${code ?? "by a signal"})`;
            child = undefined;
            key = undefined;
          }
        });
        child = started;
        key = next;
        address = account.endpoint;
      });

    // The account is read on every round, so a changed secret (a new password, another address)
    // restarts the server within a minute, as it reaches the devices.
    const ensure = Effect.gen(function* ensure() {
      const { serve } = yield* settings.get;
      const current = machine();
      if (!serve || current.folder === "") {
        yield* halt;
      } else {
        const read = yield* readAccount(current.account);
        if (read.kind === "account") {
          const next = keyOf(current, read.account);
          if (next !== key || child === undefined) {
            yield* halt;
            // Where it listens: ANKI_SERVE_LISTEN when a proxy in front serves the account's
            // address, else that address. Anki's server takes an IP; the account may name the
            // machine, so a name is resolved.
            const wanted =
              current.serveListen === ""
                ? { host: read.account.host, port: read.account.port }
                : listenOf(current.serveListen);
            if (wanted === undefined) {
              problem = `ANKI_SERVE_LISTEN is ${JSON.stringify(current.serveListen)}, not HOST:PORT ([HOST]:PORT for IPv6): the server stays stopped`;
              return {
                address: null,
                problem,
                running: false,
              };
            }
            const host = yield* Effect.tryPromise(async () => {
              const name = wanted.host;
              // IPv4 first: an address that names both is reached over IPv4 by most clients.
              const found = await lookup(name, { family: 4 }).catch(
                async () => await lookup(name)
              );
              return found.address;
            }).pipe(Effect.option);
            if (host._tag === "Some") {
              yield* launch(
                current,
                read.account,
                { host: host.value, port: wanted.port },
                next
              );
            } else {
              problem = `the sync server's host ${wanted.host} does not resolve to an address here`;
            }
          }
        } else {
          // No account any more, or one that cannot be read: nobody may sign in with the old one.
          yield* halt;
          problem =
            read.kind === "problem"
              ? read.problem
              : "no sync account is named (ANKI_ACCOUNT)";
        }
      }
      return {
        address: child === undefined ? null : address,
        problem,
        running: child !== undefined,
      };
    }).pipe(Effect.provideContext(context));

    return { ensure };
  })
);
