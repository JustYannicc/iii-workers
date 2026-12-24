import { spawnSync } from "node:child_process";

const programs: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "/usr/sbin/lsof",
  linux: "/usr/bin/lsof",
};

const listening = /^n(?:\*|127\.0\.0\.1|\[::ffff:127\.0\.0\.1\]):\d+$/mu;
const nameIn = (process: string) => {
  const found = /^(?<pid>\d+)\nc(?<name>[\w .+-]{1,40})/u.exec(process)?.groups;
  return found !== undefined && listening.test(process)
    ? `${found.name} (process ${found.pid})`
    : undefined;
};

// Reads lsof's field output: a process, its name, then each address it listens
// on. Another address on the same port is somebody else's business. A program
// chooses its own name, so only plain characters may reach the terminal.
export const holderIn = (fields: string) =>
  fields
    .split(/^p/mu)
    .map(nameIn)
    .find((name) => name !== undefined);

// Names the program listening on a port. Another user's program is not visible.
export const portHolder = (
  port: number,
  program = programs[process.platform]
) => {
  if (program === undefined) {
    return;
  }
  const { error, stdout } = spawnSync(
    program,
    ["-nP", "-w", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpcn"],
    {
      encoding: "utf-8",
      timeout: 2000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
    }
  );
  // A missing lsof leaves no output to read, a slow one only part of it.
  return error === undefined ? holderIn(stdout) : undefined;
};
