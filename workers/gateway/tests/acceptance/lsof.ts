import { spawn } from "node:child_process";
import { isIP } from "node:net";

import { requireLsof } from "./startup-lsof.ts";

export type State = "free" | "occupied" | "inconclusive";

const header = /^COMMAND +PID +USER +FD +TYPE +DEVICE +SIZE\/OFF +NODE +NAME$/u;
const listener =
  /^\S+ +[1-9]\d* +\S+ +\d+[ruw] +IPv(?<family>[46]) +(?:0x[\da-fA-F]+|\d+) +0t0 +TCP +(?<host>\*|\[[^\]]+\]|[\d.]+):(?<port>\d+) +\(LISTEN\)$/u;

const matches = (line: string, port: number) => {
  const fields = listener.exec(line)?.groups;
  if (fields?.host === undefined || fields.port !== String(port)) {
    return false;
  }
  const { host, family } = fields;
  if (host === "*") {
    return true;
  }
  return family === "6"
    ? host.startsWith("[") && isIP(host.slice(1, -1)) === 6
    : isIP(host) === 4;
};

export const parseLsof = (
  port: number,
  status: number | null,
  stdout: string,
  stderr: string
): State => {
  if (stderr !== "") {
    return "inconclusive";
  }
  // Only an empty, diagnostic-free no-match exit establishes absence.
  if (status === 1 && stdout === "") {
    return "free";
  }
  if (status !== 0 || !stdout.endsWith("\n")) {
    return "inconclusive";
  }
  const [columns, ...rows] = stdout.slice(0, -1).split("\n");
  return columns !== undefined &&
    header.test(columns) &&
    rows.length > 0 &&
    rows.every((row) => matches(row, port))
    ? "occupied"
    : "inconclusive";
};

export const listenerDeadline = (
  port: number,
  timeout: number,
  now = () => performance.now()
) => {
  const start = now();
  // A delayed close event can run before the overdue timeout callback.
  return (status: number | null, output: string, failed: boolean): State =>
    failed || now() - start >= timeout
      ? "inconclusive"
      : parseLsof(port, status, output, "");
};

export const inspectListener = (
  port: number,
  args: string[] = [],
  timeout = 5000
) => {
  const onClose = listenerDeadline(port, timeout);
  const child = spawn(
    requireLsof(),
    ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", ...args],
    {
      env: { PATH: process.env.PATH },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  const { promise, resolve } = Promise.withResolvers<State>();
  let output = "";
  let failed = false;
  const fail = () => {
    failed = true;
  };
  const timer = setTimeout(() => {
    fail();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }, timeout);
  child.on("error", fail);
  child.stderr.once("error", fail);
  child.stdout.once("error", fail);
  child.stderr.on("data", fail);
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
    if (failed) {
      return;
    }
    output += chunk;
    if (output.length > 65_536) {
      fail();
    }
  });
  child.once("close", (status) => {
    clearTimeout(timer);
    resolve(onClose(status, output, failed));
  });
  return { child, result: promise };
};

export const checkListener = async (port: number): Promise<State> => {
  try {
    return await inspectListener(port).result;
  } catch {
    return "inconclusive";
  }
};
