import { spawnSync } from "node:child_process";

// One full-width snapshot of our own user's processes. Never retain arguments
// or use an observation as authority to signal a process.
export const inspect = (
  output: string,
  markers: readonly string[],
  self: number
) => {
  let running = 0;
  let stopped = 0;
  let complete = false;
  for (const line of output.trimEnd().split("\n")) {
    const row = /^\s*(?<pid>\d+)\s+(?<state>\S+)\s+(?<command>.+)$/u.exec(
      line
    )?.groups;
    if (row?.command === undefined || row.state === undefined) {
      return { complete: false, running, stopped };
    }
    if (Number(row.pid) === self) {
      complete = true;
    } else if (
      markers.some((marker) => row.command?.includes(marker) === true)
    ) {
      if (row.state.startsWith("T") || row.state.startsWith("t")) {
        stopped += 1;
      } else {
        running += 1;
      }
    }
  }
  return { complete, running, stopped };
};

export const survivors = (markers: readonly string[]) => {
  const uid = process.getuid?.();
  if (uid === undefined) {
    return { complete: false, running: 0, stopped: 0 };
  }
  const result = spawnSync(
    "ps",
    ["-ww", "-U", String(uid), "-o", "pid=,stat=,args="],
    {
      encoding: "utf-8",
      timeout: 10_000,
      maxBuffer: 32 * 1024 * 1024,
    }
  );
  if (result.status !== 0 || result.error || result.stderr.trim() !== "") {
    return { complete: false, running: 0, stopped: 0 };
  }
  return inspect(result.stdout, markers, process.pid);
};
