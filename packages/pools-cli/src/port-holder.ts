import { spawnSync } from "node:child_process";

const programs: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "/usr/sbin/lsof",
  linux: "/usr/bin/lsof",
};

// Reads lsof's field output. A program chooses its own name, so only plain
// characters may reach the terminal.
export const holderIn = (fields: string) => {
  const found = /^p(?<pid>\d+)\nc(?<name>[\w .+-]{1,40})/mu.exec(
    fields
  )?.groups;
  return found === undefined
    ? undefined
    : `${found.name} (process ${found.pid})`;
};

// Names the program listening on a port. Another user's program is not visible.
export const portHolder = (port: number) => {
  const program = programs[process.platform];
  if (program === undefined) {
    return;
  }
  const { stdout } = spawnSync(
    program,
    ["-nP", "-w", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"],
    { encoding: "utf-8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }
  );
  // Without lsof there is no output at all, whatever the types say.
  return holderIn(stdout);
};
