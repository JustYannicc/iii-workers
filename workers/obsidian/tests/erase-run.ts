// Erasing as it is asked for: look first, say back what is there, and the person's yes to that.
import assert from "node:assert/strict";

import type { Result } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import {
  bin,
  eraseNote,
  forgetVersions,
  push,
  versions,
} from "../src/contracts.ts";
import { gitIn, ok, run } from "./vault-run.ts";

const gate = new GateStandIn();

type Done = typeof eraseNote.output.Type;

const SESSION = "s_1";

/** Makes a call that asks, after the person said yes to exactly that call. */
export const agreed = async <I, E>(
  root: string,
  contract: FunctionSpec<I, Done, E>,
  input: I
) => {
  gate.clear();
  gate.allow(contract, input, SESSION);
  const { result } = await run(
    root,
    call(contract, input, { metadata: { __harness_session: SESSION } }),
    "",
    gate
  );
  return result;
};

export const done = <A, E>(result: Result.Result<A, E>) => {
  if (result._tag === "Failure") {
    assert.fail(JSON.stringify(result.failure));
  }
  return result.success;
};

/** The call that erases the deleted note at `path`, as the bin has it now. */
export const erasingOf = async (root: string, path: string) => {
  const { notes } = await ok(root, call(bin, {}));
  const row = notes.find((each) => each.path === `${path}.md`);
  assert.ok(row !== undefined, `${path} is in the bin`);
  const { also, by, check, versions: many } = row;
  return { also, by, check, path, versions: many };
};

/** The call that forgets the older versions of the note at `path`, as they are now. */
export const forgettingOf = async (root: string, path: string) => ({
  ...(await ok(root, call(versions, { path }))),
  path,
});

export const erased = async (root: string, path: string) =>
  done(await agreed(root, eraseNote, await erasingOf(root, path)));

export const forgotten = async (root: string, path: string) =>
  done(await agreed(root, forgetVersions, await forgettingOf(root, path)));

export const main = (root: string) => gitIn(root, "rev-parse", "main");

export const pushed = async (
  root: string,
  base: string | null,
  edits: Record<string, string | null>
) => await ok(root, call(push, pushOf(base, edits)));

let operations = 0;
export const pushOf = (
  base: string | null,
  edits: Record<string, string | null>
) => {
  operations += 1;
  return {
    base,
    device: "laptop",
    edits: Object.entries(edits).map(([path, content]) => ({ content, path })),
    operation: `operation-${String(operations)}`,
  };
};
