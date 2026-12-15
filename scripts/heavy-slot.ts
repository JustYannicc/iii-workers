// The repository's heavy runs (the whole-repo lint, type check, tests, check:worker, the template
// proof and pnpm land) take a slot from one small pool shared by every worktree on this machine,
// so many worktrees working at once queue instead of starving the machine. The package.json entry
// of each heavy script calls this with the script that does the work:
//   node scripts/heavy-slot.ts <script> [args…]    runs `pnpm run <script> [args…]` once a slot is free
// III_HEAVY_SLOTS sets the pool's size (default 3). What a run starts runs inside its slot. On CI,
// where each job has a machine of its own, there is no pool.
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Option, Schema } from "effect";

/** Set for everything a run starts, so a heavy script inside a heavy run takes no second slot. */
const HELD = "III_HEAVY_SLOT";
const DEFAULT_SLOTS = 3;
const POLL_MS = 2000;
// A slot taken by a process that died before it wrote its owner, after this long, is free again.
const UNOWNED_GRACE_MS = 30_000;

export const poolDir = (home = homedir()) =>
  path.join(
    process.env.XDG_CACHE_HOME ?? path.join(home, ".cache"),
    "iii-workers",
    "heavy-slots"
  );

export const slotCount = (value = process.env.III_HEAVY_SLOTS): number => {
  const count = Number(value);
  return Number.isInteger(count) && count > 0 ? count : DEFAULT_SLOTS;
};

/** Whether a process is still running. */
export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it runs, as another user.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

const decodeOwner = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ pid: Schema.Int }))
);

const pidIn = (file: string): number | undefined => {
  try {
    return Option.getOrUndefined(
      Option.map(decodeOwner(readFileSync(file, "utf-8")), (owner) => owner.pid)
    );
  } catch {
    return undefined;
  }
};

/** Frees a slot whose owner has died, or that nobody claimed in time. */
export const reclaim = (slot: string, now = Date.now()): void => {
  const pid = pidIn(path.join(slot, "owner.json"));
  if (pid === undefined) {
    const made = statSync(slot, { throwIfNoEntry: false })?.mtimeMs ?? now;
    if (now - made > UNOWNED_GRACE_MS) {
      rmSync(slot, { force: true, recursive: true });
    }
    return;
  }
  if (!alive(pid)) {
    rmSync(slot, { force: true, recursive: true });
  }
};

/** Takes a free slot and returns its folder, or undefined when all are taken. */
export const take = (
  pool: string,
  slots: number,
  owner: { readonly pid: number; readonly script: string; readonly cwd: string }
): string | undefined => {
  for (let index = 0; index < slots; index += 1) {
    const slot = path.join(pool, `slot-${index}`);
    reclaim(slot);
    try {
      mkdirSync(slot);
    } catch {
      continue;
    }
    writeFileSync(
      path.join(slot, "owner.json"),
      JSON.stringify({ ...owner, started: new Date().toISOString() })
    );
    return slot;
  }
  return undefined;
};

/** The live runs that started waiting before `me`; dead waiters are cleared on the way. */
export const ahead = (queue: string, me: string): number =>
  readdirSync(queue)
    .filter((name) => name < me)
    .filter((name) => {
      const pid = Number(name.split("-")[1]);
      if (Number.isInteger(pid) && alive(pid)) {
        return true;
      }
      rmSync(path.join(queue, name), { force: true });
      return false;
    }).length;

const runIt = async (
  script: string,
  env: NodeJS.ProcessEnv
): Promise<number> => {
  const child = spawn(
    "pnpm",
    ["run", "--silent", script, ...process.argv.slice(3)],
    {
      env,
      stdio: "inherit",
    }
  );
  const forward = (signal: NodeJS.Signals) => () => {
    child.kill(signal);
  };
  process.on("SIGINT", forward("SIGINT"));
  process.on("SIGTERM", forward("SIGTERM"));
  await once(child, "close");
  return child.exitCode ?? (child.signalCode === null ? 1 : 128);
};

/** Waits for this run's turn and a free slot, saying how many runs are ahead when that changes. */
const waitForSlot = async (
  wait: {
    readonly queue: string;
    readonly me: string;
    readonly pool: string;
    readonly slots: number;
    readonly script: string;
  },
  said = -1
): Promise<string> => {
  const before = ahead(wait.queue, wait.me);
  const slot =
    before === 0
      ? take(wait.pool, wait.slots, {
          cwd: process.cwd(),
          pid: process.pid,
          script: wait.script,
        })
      : undefined;
  if (slot !== undefined) {
    return slot;
  }
  if (before !== said) {
    console.error(
      `${wait.script}: waiting for a slot (${before} ahead, ${wait.slots} slots on this machine)`
    );
  }
  await sleep(POLL_MS);
  return await waitForSlot(wait, before);
};

const main = async (script: string | undefined): Promise<number> => {
  if (script === undefined) {
    console.error("Usage: node scripts/heavy-slot.ts <package.json script>");
    return 2;
  }
  if (process.env[HELD] !== undefined || process.env.CI !== undefined) {
    return await runIt(script, process.env);
  }
  const pool = poolDir();
  const queue = path.join(pool, "waiting");
  mkdirSync(queue, { recursive: true });
  const me = `${process.hrtime.bigint().toString().padStart(20, "0")}-${process.pid}`;
  const ticket = path.join(queue, me);
  writeFileSync(ticket, script);
  let taken: string;
  try {
    taken = await waitForSlot({
      me,
      pool,
      queue,
      script,
      slots: slotCount(),
    });
  } finally {
    rmSync(ticket, { force: true });
  }
  const free = () => {
    rmSync(taken, { force: true, recursive: true });
  };
  process.on("exit", free);
  try {
    return await runIt(script, { ...process.env, [HELD]: taken });
  } finally {
    free();
  }
};

if (import.meta.main) {
  process.exitCode = await main(process.argv[2]);
}
