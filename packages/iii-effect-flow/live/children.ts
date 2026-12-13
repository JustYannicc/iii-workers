// The child processes a live proof starts end with it. SIGINT (Ctrl-C) or SIGTERM ends a script
// without running its `finally`, and a child whose output goes to a file has nothing tying it to
// its parent: so on either signal each child still running gets SIGTERM, then SIGKILL after a
// grace, and the script exits as the signal would have ended it.
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";

const STOP_GRACE_MS = 3000;
// Exit codes a shell gives a process ended by the signal: 128 plus its number.
const EXIT_CODE = { SIGINT: 130, SIGTERM: 143 } as const;

const running = new Set<ChildProcess>();

const stop = async (child: ChildProcess) => {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
  }, STOP_GRACE_MS);
  await exited;
  clearTimeout(timer);
};

const onSignal = async (signal: keyof typeof EXIT_CODE) => {
  await Promise.all([...running].map(stop));
  process.exit(EXIT_CODE[signal]);
};

let installed = false;
const install = () => {
  if (installed) {
    return;
  }
  installed = true;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    // Once: a second Ctrl-C while the children stop ends the script at once.
    process.once(signal, () => {
      onSignal(signal).catch(() => process.exit(EXIT_CODE[signal]));
    });
  }
  // Any other way out (an uncaught error, a `process.exit` before the `finally`) kills what is left.
  process.on("exit", () => {
    for (const child of running) {
      child.kill("SIGKILL");
    }
  });
};

/** Stop `child` with this process: on SIGINT, SIGTERM or exit, whichever comes first. */
export const endsWithThisProcess = (child: ChildProcess): ChildProcess => {
  install();
  running.add(child);
  child.once("exit", () => {
    running.delete(child);
  });
  return child;
};
