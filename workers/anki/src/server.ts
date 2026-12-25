// Anki's own sync server (`python -m anki.syncserver`, shipped in the anki package), run by the
// worker when the serve setting is on, so Anki on a phone and a computer sync with the same place
// the worker's collection does. One user, the sync account; its data is under
// <ANKI_FOLDER>/server, apart from the worker's collection. Where it listens is listen.ts's
// decision; what already holds the port is held.ts's.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { Context, Effect, Layer, Option } from "effect";
import { failureName } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import type { ServerCode as ServerCodes } from "./contract/sync.ts";
import {
  forgetPid,
  forgetPidNow,
  holderOf,
  rememberPidNow,
  stopLeftover,
} from "./held.ts";
import { listenAt } from "./listen.ts";
import type { Listen } from "./listen.ts";
import { machine, pythonCommand, readAccount } from "./machine.ts";
import type { Account, Machine } from "./machine.ts";
import { settings } from "./settings.ts";
import { syncUserEnvironment } from "./sync-user.ts";

type ServerCode = typeof ServerCodes.Type;

export interface ServerState {
  readonly running: boolean;
  /** The account's address, which the devices use, while the server runs. */
  readonly address: string | null;
  /** Where the server says it listens, from its startup line. */
  readonly listening: string | null;
  /** Whether the address it was started on is loopback, or beyond it by the operator's word. */
  readonly listen: "loopback" | "beyond_loopback" | null;
  readonly problem: { readonly code: ServerCode; readonly text: string } | null;
  /** The pid of a sync server a previous worker left running, stopped in this round. */
  readonly leftover: number | null;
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
    current.serveBeyondLoopback,
    account.fingerprint,
  ]);

const MINUTE = 60_000;

/**
 * How long a server that stopped waits before it starts again: a minute after the first stop,
 * doubling up to an hour while it keeps stopping within five minutes of starting.
 */
export const restartDelay = (stops: number) =>
  Math.min(2 ** Math.max(stops - 1, 0), 60) * MINUTE;

/** The address in Anki's startup line, `INFO listening addr=127.0.0.1:27701`, colours or not. */
export const listeningOf = (line: string): string | undefined =>
  /listening addr=(?<addr>\S+)/u.exec(stripVTControlCharacters(line))?.groups
    ?.addr;

/**
 * The worker's environment without what Anki's server reads as users: a SYNC_USER2 or a
 * PASSWORDS_HASHED from the host would add a user or change how its password is read.
 */
const inherited = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:SYNC_USER\d+|PASSWORDS_HASHED)$/u.test(name)
    )
  );

/**
 * What the sync server is started with, besides the worker's own environment: its data folder,
 * where it listens, and its one user, the account's password as a hash only (sync-user.ts).
 */
export const serverEnvironment = (
  folder: string,
  account: Pick<Account, "password" | "username">,
  at: Pick<Listen, "host" | "port">
) =>
  syncUserEnvironment(folder, account.username, account.password).pipe(
    Effect.map((user) => ({
      ...user,
      SYNC_BASE: path.join(folder, "server"),
      SYNC_HOST: at.host,
      SYNC_PORT: String(at.port),
    }))
  );

// A server a previous worker on this folder left behind (it was killed hard) is stopped whenever
// this worker runs none, whether or not it is to start its own: it would still take the old
// account. The pid it stopped, or null.
const sweep = (folder: string) =>
  Effect.gen(function* sweepLeftover() {
    const leftover = yield* stopLeftover(folder).pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          `anki: a sync server left behind could not be checked (${failureName(error)})`
        ).pipe(Effect.as(Option.none<number>()))
      )
    );
    return Option.getOrNull(leftover);
  });

export const syncServerLive = Layer.effect(
  SyncServer,
  Effect.gen(function* syncServer() {
    const context = yield* Effect.context<
      IIIWorker | Effect.Services<typeof settings.get>
    >();
    let child: ChildProcess | undefined;
    let key: string | undefined;
    let folder = "";
    let address: string | null = null;
    let listening: string | null = null;
    let listen: Listen | undefined;
    let problem: ServerState["problem"] = null;
    // The last server that stopped by itself: with what, how often in a row, and when it may
    // start again.
    let stopped: { key: string; stops: number; retryAt: number } | undefined;

    // Waits for the old server to go, so a new one never finds its port still taken.
    const stop = Effect.callback<undefined>((resume) => {
      const stopping = child;
      child = undefined;
      key = undefined;
      listening = null;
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
    const halt = Effect.gen(function* haltServer() {
      yield* stop;
      if (folder !== "") {
        yield* forgetPid(folder).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              `anki: the sync server's pidfile could not be removed (${failureName(error)})`
            )
          )
        );
      }
    });
    yield* Effect.addFinalizer(() => halt);

    const fail = (code: ServerCode, text: string) => {
      problem = { code, text };
    };

    // A stop the worker did not ask for: report it, and start again after a delay that grows
    // while the server keeps stopping soon after it started.
    const stoppedBy = (
      started: ChildProcess,
      startedAt: number,
      code: ServerCode,
      text: string
    ) => {
      if (child !== started || key === undefined) {
        return;
      }
      // Not this worker's any more: its pid must not stay named for another process to get.
      const forgotten = forgetPidNow(folder)
        ? ""
        : "; its pidfile could not be removed";
      const stops =
        stopped?.key === key && Date.now() - startedAt < 5 * MINUTE
          ? stopped.stops + 1
          : 1;
      const retryAt = Date.now() + restartDelay(stops);
      stopped = { key, retryAt, stops };
      fail(
        code,
        `${text}; it starts again at ${new Date(retryAt).toISOString()} (stop ${stops} in a row)${forgotten}`
      );
      child = undefined;
      key = undefined;
      listening = null;
    };

    const launch = (
      current: Machine,
      account: Account,
      at: Listen,
      next: string
    ) =>
      Effect.gen(function* launchServer() {
        const [command, args] = pythonCommand(current.python, [
          "-m",
          "anki.syncserver",
        ]);
        const own = yield* serverEnvironment(current.folder, account, at);
        const startedAt = Date.now();
        const started = spawn(command, args, {
          env: { ...inherited(), ...own },
          stdio: ["ignore", "pipe", "pipe"],
        });
        // Its pid, kept for a worker that starts after this one was killed, before any of its
        // events can run. Node sets it as spawn returns, undefined when no process was made.
        const notKept =
          started.pid === undefined
            ? null
            : rememberPidNow(current.folder, started.pid);
        // Its log goes on to the worker's, and its startup line says where it listens: read line
        // by line, since a chunk may end inside one.
        const reader = () => {
          let partial = "";
          return (chunk: Buffer) => {
            process.stderr.write(chunk);
            const lines = (partial + chunk.toString("utf-8")).split("\n");
            partial = lines.pop() ?? "";
            for (const line of lines) {
              const said = listeningOf(line);
              if (said !== undefined && child === started) {
                listening = said;
              }
            }
          };
        };
        started.stdout.on("data", reader());
        started.stderr.on("data", reader());
        started.on("error", (failure: NodeJS.ErrnoException) => {
          stoppedBy(
            started,
            startedAt,
            "server_unstartable",
            `the sync server could not start (${failure.code ?? "error"})`
          );
        });
        started.on("exit", (code) => {
          stoppedBy(
            started,
            startedAt,
            "server_exited",
            `the sync server stopped (exit ${code ?? "by a signal"})`
          );
        });
        // Whatever stopped the last one is over; an error from this one sets its own. A server
        // for other settings or another account ends the last one's wait, so going back to
        // those starts at once instead of leaving this one serving.
        problem = null;
        if (stopped?.key !== next) {
          stopped = undefined;
        }
        child = started;
        key = next;
        ({ folder } = current);
        ({ endpoint: address } = account);
        listen = at;
        if (notKept !== null) {
          yield* Effect.logWarning(
            `anki: the sync server's pid could not be kept (${notKept}): a worker killed now leaves it running`
          );
        }
      });

    // Where it listens, and whether anything is in the way: anything holding the port is named
    // and left alone.
    const start = (current: Machine, account: Account, next: string) =>
      Effect.gen(function* startServer() {
        const at = yield* listenAt(
          current.serveListen,
          account.port,
          current.serveBeyondLoopback
        );
        if (at._tag === "Stopped") {
          fail(at.code, at.problem);
          return;
        }
        const holder = yield* holderOf(at.host, at.port);
        if (holder.held) {
          const command = Option.match(holder.command, {
            onNone: () => "",
            onSome: (line) => ` (${line})`,
          });
          const who = Option.match(holder.pid, {
            onNone: () => "a process this machine's lsof could not name",
            onSome: (pid) => `pid ${pid}${command}`,
          });
          fail(
            "port_held",
            `port ${at.port} on ${at.host} is held by ${who}, not a sync server this worker started: the server stays stopped until it is free`
          );
        } else {
          yield* launch(current, account, at, next);
        }
      });

    // The account is read on every round, so a changed secret (a new password, another address)
    // restarts the server within a minute, as it reaches the devices.
    const ensure = Effect.gen(function* ensure() {
      const { serve } = yield* settings.get;
      const current = machine();
      const leftover =
        child === undefined && current.folder !== ""
          ? yield* sweep(current.folder)
          : null;
      if (!serve || current.folder === "") {
        // Off: nothing to report, and turning it on again starts at once.
        yield* halt;
        problem = null;
        stopped = undefined;
      } else {
        const read = yield* readAccount(current.account);
        if (read.kind === "account") {
          const next = keyOf(current, read.account);
          // A few seconds early counts: the tick that comes a minute later is the one meant.
          const resting =
            stopped?.key === next && Date.now() + 5000 < stopped.retryAt;
          if ((next !== key || child === undefined) && !resting) {
            yield* halt;
            yield* start(current, read.account, next);
          }
        } else {
          // No account any more, or one that cannot be read: nobody may sign in with the old one.
          yield* halt;
          stopped = undefined;
          if (read.kind === "problem") {
            fail("account_unreadable", read.problem);
          } else {
            fail("no_account", "no sync account is named (ANKI_ACCOUNT)");
          }
        }
      }
      const running = child !== undefined;
      let kind: ServerState["listen"] = null;
      if (running && listen !== undefined) {
        kind = listen.beyondLoopback ? "beyond_loopback" : "loopback";
      }
      return {
        address: running ? address : null,
        leftover,
        listen: kind,
        listening: running ? listening : null,
        problem,
        running,
      } satisfies ServerState;
    }).pipe(Effect.provideContext(context));

    return { ensure };
  })
);
