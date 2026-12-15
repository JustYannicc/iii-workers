// The calls the lander (scripts/lander.ts, scripts/lander-runs.ts) makes to git and GitHub, each
// bounded so no one call holds the queue.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

import { GH_TIMEOUT_MS } from "./lander-decision.ts";

// A call to GitHub's API answers in seconds or not at all (GH_TIMEOUT_MS, which finish's budget
// counts); a fetch or a push moves the repository's objects, and gets longer.
const GIT_TIMEOUT_MS = 5 * 60 * 1000;

export const run = (
  command: string,
  args: readonly string[],
  cwd?: string
): string =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: command === "git" ? GIT_TIMEOUT_MS : GH_TIMEOUT_MS,
  }).trim();

/** The first line of what an error said (`String(error)`, so `Error: …` for one). */
export const firstLine = (said: string): string => said.split("\n")[0] ?? "";

// Every git call runs with hooks and filters off: a hook in the pull request's tree (core.hooksPath
// is a path inside the working tree) would otherwise run its code with this job's token, and a
// git-lfs filter would act on the pull request's .gitattributes.
export const NO_HOOKS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "filter.lfs.process=",
  "-c",
  "filter.lfs.smudge=",
  "-c",
  "filter.lfs.required=false",
] as const;

export const git = (args: readonly string[], cwd?: string): string =>
  run("git", [...NO_HOOKS, ...args], cwd);

export const attempt = (command: string, args: readonly string[]): boolean => {
  try {
    run(command, args);
    return true;
  } catch {
    return false;
  }
};

export const repo = (): string => {
  const name = process.env.GITHUB_REPOSITORY;
  if (name === undefined || !/^[\w.-]+\/[\w.-]+$/u.test(name)) {
    throw new Error("GITHUB_REPOSITORY is not set to owner/name");
  }
  return name;
};

export const api = (args: readonly string[]): string =>
  run("gh", ["api", ...args]);

/** What a paginated `gh api … --jq` printed, a line per value. */
export const lines = (said: string): string[] =>
  said.split("\n").filter((line) => line !== "");

export const output = (values: Readonly<Record<string, string>>): void => {
  const file = process.env.GITHUB_OUTPUT;
  const text = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
  if (file === undefined) {
    process.stdout.write(text);
    return;
  }
  appendFileSync(file, text);
};

export const SHA = /^[0-9a-f]{40}$/u;

export const given = (name: string, pattern: RegExp): string => {
  const value = process.env[name] ?? "";
  if (!pattern.test(value)) {
    throw new Error(`${name} is not set as expected`);
  }
  return value;
};

/** A workflow command's message, with what would end it or start a new one escaped. */
export const commandText = (text: string): string =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
