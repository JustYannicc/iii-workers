// The worker behind stand-ins for connect, google-drive and approval-gate: a call that asks
// nobody, one the person allowed, one they said no to, and the line they read.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import {
  copyFile,
  createPermission,
  getFile,
  listPermissions,
  updateFile,
} from "google-drive/contracts";
import { call, implement, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";

import { functions } from "../src/functions.ts";
import { google } from "./harness.ts";

/** A Google Form as google-drive::files::get answers it. */
export const FILE = {
  created_at: "2026-12-01T09:00:00Z",
  description: null,
  drive_id: null,
  editors_can_share: true,
  folder_color: null,
  id: "form1",
  locked: false,
  mime_type: "application/vnd.google-apps.form",
  modified_at: "2026-12-08T09:00:00Z",
  name: "Summer party",
  owned_by_me: true,
  parents: ["folderA"],
  shared: false,
  shortcut_to: null,
  size: null,
  starred: false,
  trashed: false,
  viewed_at: null,
  viewers_can_copy: true,
  web_link: "https://docs.google.com/forms/d/form1/edit",
};
type File = Partial<typeof getFile.output.Type>;

type Listed = typeof listPermissions.output.Type;
/** One of Drive's permissions of a form. */
export const permission = (
  type: string,
  given: Partial<Listed["permissions"][number]> = {}
): Listed["permissions"][number] => ({
  allow_discovery: null,
  display_name: null,
  domain: null,
  email: null,
  expires_at: null,
  id: `p-${type}`,
  pending_owner: false,
  role: "reader",
  type,
  view: "published",
  ...given,
});

/** What stands in, and how: Drive's file, who may answer it, and Google's own answers. */
export interface There {
  readonly answer?: (sent: Sent) => Answer;
  readonly copy?: string;
  /** Pages of who may do what with the form, in order; none when Drive is not turned on. */
  readonly permissions?: readonly (readonly Listed["permissions"][number][])[];
  readonly file?: File;
}

export const ANYONE = [[permission("anyone")]];
export const ANYONE_NOW = { anyone: true, domains: [], named: 0 };

type Asked =
  | typeof copyFile.input.Type
  | typeof createPermission.input.Type
  | typeof getFile.input.Type
  | typeof listPermissions.input.Type
  | typeof updateFile.input.Type;

const drive = (there: There, asked: { id: string; input: Asked }[]) => {
  const did = <A>(id: string, input: Asked, answer: A) =>
    Effect.sync(() => {
      asked.push({ id, input });
      return answer;
    });
  const pages = there.permissions;
  return serve(
    implement(getFile, (input) =>
      did(getFile.id, input, { ...FILE, id: input.id, ...there.file })
    ),
    implement(updateFile, (input) =>
      did(updateFile.id, input, {
        ...FILE,
        ...there.file,
        id: input.id,
        name: input.name ?? there.file?.name ?? FILE.name,
        trashed: input.trashed ?? false,
      })
    ),
    implement(copyFile, (input) =>
      did(copyFile.id, input, {
        ...FILE,
        id: there.copy ?? "form2",
        web_link: null,
      })
    ),
    implement(createPermission, (input) => {
      const { view: _none, ...made } = permission(input.type, { id: "perm1" });
      return did(createPermission.id, input, made);
    }),
    ...(pages === undefined
      ? []
      : [
          implement(listPermissions, (input) => {
            const at = Number(input.page_token ?? "0");
            return did(listPermissions.id, input, {
              next_page_token: at + 1 < pages.length ? String(at + 1) : null,
              permissions: pages[at] ?? [],
            });
          }),
        ])
  );
};

/** approval-gate with receipts, standing in: only a person's allow of a call lets it run. */
const gate = new GateStandIn();
const SESSION = "s_1";
/** The call as the agent harness makes it for a session, once the gate released it. */
const fromSession = { metadata: { __harness_session: SESSION } };

const worker = (there: There) => {
  const asked: { id: string; input: Asked }[] = [];
  const { run, sent } = withConnect(
    Layer.mergeAll(functions, drive(there, asked), serve(gate.consume)),
    there.answer ?? google,
    { caller: { worker: "harness" } }
  );
  return { asked, run, sent };
};

interface Failed extends Error {
  readonly _tag: string;
}

/**
 * A contract as a caller without its types sees it, such as an agent: whatever fields it names
 * arrive, where a typed call leaves out what the contract does not have.
 */
export const untyped = <I, O, E>({
  description,
  error,
  id,
  output,
}: FunctionSpec<I, O, E>) =>
  defineFunction({
    description,
    error,
    id,
    input: Schema.Record(Schema.String, Schema.Json),
    output,
  });

const READS: ReadonlySet<string> = new Set([getFile.id, listPermissions.id]);

const calling =
  (way: "alone" | "allowed" | "denied") =>
  async <I, O, E extends Failed>(
    contract: FunctionSpec<I, O, E>,
    input: I,
    there: There = {}
  ) => {
    gate.clear();
    if (way === "allowed") {
      gate.allowShownWhole(contract, input, SESSION);
    }
    if (way === "denied") {
      gate.decide("person_denies", SESSION, contract.id, input);
    }
    const { asked, run, sent } = worker(there);
    const result = await run(
      way === "alone"
        ? call(contract, input)
        : call(contract, input, fromSession)
    );
    return {
      /** What was sent to Google that changes something, there or through google-drive. */
      changes: sent.filter(({ method }) => method !== "GET"),
      drove: asked.filter(({ id }) => !READS.has(id)),
      failure: result._tag === "Failure" ? result.failure : undefined,
      reached: sent.length + asked.length,
      sent,
      success: result._tag === "Success" ? result.success : undefined,
    };
  };

/** A call that asks nobody. */
export const runs = calling("alone");
/** A call the person allowed exactly as it is. */
export const allowed = calling("allowed");
/** A call the person said no to. */
export const denied = calling("denied");

type Describe<I> = FunctionSpec<
  { readonly arguments: I },
  { readonly summary: string },
  never
>;

/** What the person approving each of these calls reads, all from one worker. */
export const linesOf = async <I>(
  describe: Describe<I>,
  inputs: readonly I[]
) => {
  const { run } = worker({});
  const result = await run(
    Effect.all(inputs.map((input) => call(describe, { arguments: input })))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.map(({ summary }) => summary);
};

/** What the person approving the call reads. */
export const lineOf = async <I>(describe: Describe<I>, input: I) => {
  const [line = ""] = await linesOf(describe, [input]);
  return line;
};
