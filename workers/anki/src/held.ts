// What holds the sync server's port. A worker killed hard leaves its sync server running: the
// server is a child process, and nothing tells it the worker is gone. Its pid is kept in
// <ANKI_FOLDER>/server/sync-server.pid while it runs, so the next worker stops that server and
// starts its own, instead of failing on a taken port every minute. A port held by anything else
// is left alone and named.
import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

import { Effect, Option, Schedule } from "effect";

export const pidfileOf = (folder: string) =>
  path.join(folder, "server", "sync-server.pid");

/**
 * Keeps a server's pid, at once, before its exit can be heard: an exit handler that ran first
 * would remove the file and leave a dead pid written after it. Why it failed, or null.
 */
export const rememberPidNow = (folder: string, pid: number) => {
  try {
    mkdirSync(path.dirname(pidfileOf(folder)), { recursive: true });
    writeFileSync(pidfileOf(folder), `${pid}\n`);
    return null;
  } catch (error) {
    return String(error);
  }
};

export const forgetPid = (folder: string) =>
  Effect.tryPromise(async () => {
    await rm(pidfileOf(folder), { force: true });
  });

/**
 * The same, at once, for a process's exit handler: the pid of a server that is gone must not stay
 * named, or a later start could stop another process given that pid. Whether it worked.
 */
export const forgetPidNow = (folder: string) => {
  try {
    rmSync(pidfileOf(folder), { force: true });
    return true;
  } catch {
    return false;
  }
};

/** Sends a signal; false when the process is gone (or not ours to signal). */
const signal = (pid: number, name: NodeJS.Signals | 0) => {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    return false;
  }
};

const alive = (pid: number) => signal(pid, 0);

const textOf = (file: string) =>
  Effect.tryPromise(async () => await readFile(file, "utf-8")).pipe(
    Effect.option
  );

/** What a program prints, trimmed; none when it cannot run or fails. */
const output = (command: string, args: readonly string[]) =>
  Effect.callback<Option.Option<string>>((resume) => {
    // A program that hangs must not hold up the round: five seconds, then none.
    execFile(command, args, { timeout: 5000 }, (failure, stdout) => {
      resume(
        Effect.succeed(
          failure === null ? Option.some(stdout.trim()) : Option.none()
        )
      );
    });
  });

/** A process's command line: /proc on Linux, ps elsewhere; none when neither says. */
const commandLineOf = (pid: number) =>
  textOf(`/proc/${pid}/cmdline`).pipe(
    Effect.flatMap((proc) =>
      Option.isSome(proc)
        ? Effect.succeed(Option.some(proc.value.replaceAll("\0", " ").trim()))
        : output("ps", ["-o", "command=", "-p", String(pid)])
    ),
    Effect.map(Option.filter((line) => line !== ""))
  );

/** Waits up to `within` for a process to go; whether it went. */
const gone = (pid: number, within: number) =>
  Effect.sync(() => alive(pid)).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("100 millis"),
      while: (running) => running,
    }),
    Effect.timeoutOption(within),
    Effect.map(() => !alive(pid))
  );

/**
 * Stops the sync server a previous worker on this folder left running, when the pidfile names a
 * live process that is one. Returns its pid; none when there was none. The pidfile is gone after.
 */
export const stopLeftover = (folder: string) =>
  Effect.gen(function* stopLeftoverServer() {
    const written = yield* textOf(pidfileOf(folder));
    const pid = Number(Option.getOrElse(written, () => "").trim());
    const candidate =
      Number.isInteger(pid) && pid > 1 && pid !== process.pid && alive(pid);
    const command = candidate
      ? yield* commandLineOf(pid)
      : Option.none<string>();
    const leftover = Option.isSome(command)
      ? command.value.includes("anki.syncserver")
      : false;
    if (leftover) {
      signal(pid, "SIGTERM");
      if (!(yield* gone(pid, 10_000))) {
        signal(pid, "SIGKILL");
        yield* gone(pid, 5000);
      }
    }
    yield* forgetPid(folder);
    return leftover ? Option.some(pid) : Option.none<number>();
  });

/** Whether something already listens at host:port. */
const listened = (host: string, port: number) =>
  Effect.callback<boolean>((resume) => {
    const server = createServer();
    server.once("error", (failure: NodeJS.ErrnoException) => {
      resume(Effect.succeed(failure.code === "EADDRINUSE"));
    });
    server.listen({ exclusive: true, host, port }, () => {
      server.close(() => {
        resume(Effect.succeed(false));
      });
    });
  });

/** Free, or held, by whom when lsof can tell. */
export type Holder =
  | { readonly held: false }
  | {
      readonly held: true;
      readonly pid: Option.Option<number>;
      readonly command: Option.Option<string>;
    };

const FREE: Holder = { held: false };

/** What lsof says listens at a port: each process and the address it listens on (`*:P` for all). */
const listenersAt = (port: number) =>
  output("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"]).pipe(
    Effect.map((listed) => {
      const found: { pid: number; name: string }[] = [];
      let pid = 0;
      for (const line of Option.getOrElse(listed, () => "").split("\n")) {
        if (line.startsWith("p")) {
          pid = Number(line.slice(1));
        } else if (line.startsWith("n") && Number.isInteger(pid) && pid > 0) {
          found.push({ name: line.slice(1), pid });
        }
      }
      return found;
    })
  );

/**
 * Who listens at host:port. A bind at host:port that fails says it is held. Off Linux, a listener
 * on every interface at the port counts too, as lsof shows it (`*:P`): macOS lets another process
 * take 127.0.0.1 beside it, and that listener would be what the devices reach. Linux refuses that
 * bind already. A pid is named when lsof sees one (it sees only this user's processes unless root).
 */
export const holderOf = (host: string, port: number) =>
  Effect.gen(function* holder() {
    const listeners = yield* listenersAt(port);
    const everywhere = listeners.find(({ name }) => name === `*:${port}`);
    const held =
      (yield* listened(host, port)) ||
      (process.platform !== "linux" && everywhere !== undefined);
    if (!held) {
      return FREE;
    }
    // The listener at this very address when lsof shows it, else the one on every interface.
    const exact = listeners.find(
      ({ name }) => name === `${host}:${port}` || name === `[${host}]:${port}`
    );
    const named = exact ?? everywhere;
    const pid =
      named === undefined ? Option.none<number>() : Option.some(named.pid);
    const command = Option.isSome(pid)
      ? yield* commandLineOf(pid.value)
      : Option.none<string>();
    const found: Holder = { command, held: true, pid };
    return found;
  });
