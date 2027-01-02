// The worker's functions on a throwaway vault: a fresh folder per test, which the worker turns into
// its repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { GateStandIn } from "person-approval/testing";
import { afterAll } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { onHead } from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { all } from "./vault-fixture.ts";

// A throwaway vault per test: a fresh folder the worker turns into its repository.
const made: string[] = [];
afterAll(() => {
  for (const dir of made) {
    rmSync(dir, { force: true, recursive: true });
  }
});

export const vault = async (files: Record<string, string> = {}) => {
  const root = await mkdtemp(nodePath.join(tmpdir(), "obsidian-repo-"));
  made.push(root);
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(nodePath.dirname(nodePath.join(root, path)), {
        recursive: true,
      });
      await writeFile(nodePath.join(root, path), text);
    })
  );
  return root;
};

export const gitIn = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf-8" }).trim();

/**
 * How many objects' texts in the repository hold `word`, wherever Git keeps them. A request's
 * fingerprint is one of them, so a word of hexadecimal digits alone is found there by chance.
 */
export const holding = (root: string, word: string) => {
  const ids = gitIn(
    root,
    "cat-file",
    "--batch-all-objects",
    "--batch-check=%(objectname) %(objecttype)"
  )
    .split("\n")
    .flatMap((line) =>
      line.endsWith(" blob") ? [line.split(" ")[0] ?? ""] : []
    );
  return ids.filter((id) =>
    execFileSync("git", ["-C", root, "cat-file", "blob", id], {
      encoding: "utf-8",
    }).includes(word)
  ).length;
};

/** The on-head hints the stand-in devices received, in the current run. */
export const hinted: { device: string; head: string }[] = [];

/** The vaults whose notes are in the knowledge format. */
const inFormat = new Set<string>();

/** A throwaway vault in the knowledge format. */
export const knowledgeVault = async (files: Record<string, string> = {}) => {
  const root = await vault(files);
  inFormat.add(root);
  return root;
};

/** The settings of a vault at `root`. */
export const valuesFor = (root: string, agentsFolder = "") => ({
  agentName: "Agent",
  agentsFolder,
  binDays: 30,
  dailyFolder: "",
  dailyFormat: "YYYY-MM-DD",
  excluded: [],
  folder: root,
  format: inFormat.has(root) ? ("knowledge" as const) : ("plain" as const),
  maxFileBytes: 64,
  personName: "me",
  searchLimit: 20,
  timeZone: "UTC",
});

/** Serves every function, plus stand-ins for devices' on-head hints that record each call. */
export const run = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>,
  agentsFolder = "",
  /** Stands in for approval-gate; the calls then come from the agent harness, as it expects. */
  gate?: GateStandIn,
  /** The worker the calls come from; none when absent. */
  from = gate === undefined ? undefined : "harness"
) => {
  const events: WideEvent[] = [];
  hinted.length = 0;
  const stand = (device: string) =>
    implement(onHead(device), ({ head }) =>
      Effect.sync(() => {
        hinted.push({ device, head });
        return {};
      })
    );
  const caller = from === undefined ? undefined : { caller: { worker: from } };
  const worker = serve(
    ...all,
    stand("laptop"),
    stand("phone"),
    ...(gate === undefined ? [] : [gate.consume])
  ).pipe(
    Layer.provide(settings.of(valuesFor(root, agentsFolder))),
    Layer.provideMerge(
      testLayer({
        ...caller,
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

export const ok = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const { result } = await run(root, effect);
  if (result._tag === "Failure") {
    assert.fail(JSON.stringify(result.failure));
  }
  return result.success;
};

export const no = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const { result } = await run(root, effect);
  if (result._tag === "Success") {
    assert.fail(`expected a failure, got ${JSON.stringify(result.success)}`);
  }
  return result.failure;
};

/** Calls as the worker's page does, from a tab of the console. */
export const onPage = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const { result } = await run(root, effect, "", undefined, "browser:tab");
  return result;
};

/** The failures of calls that must all fail, in one run. */
export const refusals = async (
  root: string,
  effects: readonly Effect.Effect<unknown, unknown, IIIWorker>[]
) => await ok(root, Effect.all(effects.map((effect) => Effect.flip(effect))));

/** Makes the folder a vault as the worker left it before its history held the files' own bytes. */
export const olderVault = async (root: string) => {
  gitIn(root, "init", "-q", "-b", "main");
  gitIn(root, "config", "core.autocrlf", "false");
  gitIn(root, "config", "obsidian.vault", "true");
  await writeFile(nodePath.join(root, ".git/info/exclude"), ".*\n");
  return () => {
    gitIn(root, "add", "-A");
    gitIn(
      root,
      "-c",
      "user.name=Folder",
      "-c",
      "user.email=",
      "commit",
      "-qm",
      "Start the vault's history"
    );
    const head = gitIn(root, "rev-parse", "main");
    gitIn(root, "update-ref", "refs/obsidian/folder", head);
    return head;
  };
};

/** Another repository in the folder, as `git init` leaves it. */
export const repositoryAt = async (dir: string) => {
  await mkdir(nodePath.join(dir, ".git/objects"), { recursive: true });
  await mkdir(nodePath.join(dir, ".git/refs"), { recursive: true });
  await writeFile(nodePath.join(dir, ".git/HEAD"), "ref: refs/heads/main\n");
};
