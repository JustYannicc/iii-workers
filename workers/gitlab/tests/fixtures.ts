import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { listAccounts } from "connect/contracts";
import { given } from "connect/service";
import { withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
// GitLab's answers as its REST API documentation shows them, trimmed, and the worker on a
// stand-in for connect. No engine, no connect, no GitLab.
import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { implement, serve } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import type { ClicksChange } from "item-pages/click";
import { stateStandIn } from "item-pages/testing";
import { GateStandIn } from "person-approval/testing";
import { onTestFinished } from "vitest";

import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const defaults = Schema.decodeUnknownSync(settings.schema)({});

/** approval-gate with receipts, standing in: only a person's allow of a call lets it run. */
export const gate = new GateStandIn();
export const SESSION = "s_1";
/** The call as the agent harness makes it for a session, once the gate released it. */
export const fromSession = { metadata: { __harness_session: SESSION } };

/** For the rest of the test the gate signs its answers, and the worker has the key to check them. */
export const signingGate = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const folder = mkdtempSync(path.join(tmpdir(), "receipt-key-"));
  const file = path.join(folder, "approval-receipt.pub");
  writeFileSync(file, publicKey.export({ format: "pem", type: "spki" }));
  process.env.APPROVAL_RECEIPT_KEY_FILE = file;
  gate.signing = { key: privateKey };
  onTestFinished(() => {
    Reflect.deleteProperty(process.env, "APPROVAL_RECEIPT_KEY_FILE");
    gate.signing = undefined;
    rmSync(folder, { force: true, recursive: true });
  });
};

/**
 * One after another, for the same call several times: the gate keeps one allow of it, so two at once would
 * take each other's.
 */
export const oneByOne = async <A, B>(
  all: readonly A[],
  run: (one: A) => Promise<B>
) => {
  const done: B[] = [];
  for (const one of all) {
    // oxlint-disable-next-line no-await-in-loop -- that is what it is for.
    done.push(await run(one));
  }
  return done;
};

/** A person allows this call where they were shown all of it, which a commit needs. */
export const allowShownWhole = <I>(
  contract: FunctionSpec<I, unknown, unknown>,
  input: I
) => {
  signingGate();
  gate.allowShownWhole(contract, input, SESSION);
};

/** The worker with connect standing in, at an account on the given GitLab address. */
export const gitlab = (
  answer: Answer | ConnectFailure | ((sent: Sent) => Answer | ConnectFailure),
  {
    caller = { worker: "harness" },
    intercept,
    onEvent,
    owner,
    stored,
    ...options
  }: {
    /** Who calls, by the engine's own word: an agent's calls come from the harness. */
    readonly caller?: { readonly worker: string };
    readonly intercept?: TestLayerOptions["intercept"];
    readonly logLines?: number;
    readonly onEvent?: (event: WideEvent) => void;
    /** Who may send for GitLab: the worker, unless a test sends itself, as `harness`. */
    readonly owner?: string | undefined;
    readonly site?: string;
    /** The settings as they are stored, which `intercept` answers, instead of fixed ones. */
    readonly stored?: true;
  } = {}
) =>
  withConnect(
    Layer.mergeAll(
      functions.pipe(
        Layer.provide(
          stored === true
            ? settings.layer
            : settings.of({ ...defaults, ...options })
        )
      ),
      serve(gate.consume)
    ),
    answer,
    {
      account: { site: options.site ?? "gitlab.example.com" },
      caller,
      ...given({ intercept, onEvent, owner }),
      service: service.service,
    }
  );

export const ok = (body: unknown): Answer => ({ body, status: 200 });

export const user = {
  avatar_url: "https://gitlab.example.com/a.png",
  id: 7,
  name: "Ada Lovelace",
  state: "active",
  username: "ada",
  web_url: "https://gitlab.example.com/ada",
};

export const project = {
  archived: false,
  automatic_rebase_enabled: false,
  default_branch: "main",
  description: null,
  enforce_auth_checks_on_uploads: true,
  id: 42,
  last_activity_at: "2026-12-01T10:00:00.000Z",
  merge_method: "merge",
  name: "engine",
  path_with_namespace: "team/engine",
  runners_token: "GR1348941-a-secret",
  squash_option: "default_off",
  visibility: "private",
  web_url: "https://gitlab.example.com/team/engine",
};

export const mergeRequest = {
  assignees: [user],
  author: user,
  created_at: "2026-12-01T10:00:00.000Z",
  description: "Fixes the thing.",
  detailed_merge_status: "mergeable",
  draft: false,
  has_conflicts: false,
  head_pipeline: null,
  id: 1001,
  iid: 12,
  labels: ["bug"],
  merged_at: null,
  project_id: 42,
  reviewers: [],
  sha: "abc123",
  source_branch: "fix/thing",
  source_project_id: 42,
  state: "opened",
  target_branch: "main",
  title: "Fix the thing",
  updated_at: "2026-12-02T10:00:00.000Z",
  user_notes_count: 2,
  web_url: "https://gitlab.example.com/team/engine/-/merge_requests/12",
};

/** The head commit of the version of that number: a whole hash, as a call has to give it. */
export const headOf = (id: number) => String(id).repeat(40);
/** A version of a merge request's diff, its other commits named after its number. */
export const versionOf = (id: number) => ({
  base_commit_sha: `base${id}`,
  created_at: "2026-12-02T10:00:00.000Z",
  head_commit_sha: headOf(id),
  id,
  merge_request_id: 1001,
  real_size: "3",
  start_commit_sha: `start${id}`,
  state: "collected",
});

export const pipeline = {
  created_at: "2026-12-02T10:00:00.000Z",
  id: 900,
  iid: 31,
  project_id: 42,
  ref: "fix/thing",
  sha: "abc123",
  source: "merge_request_event",
  status: "failed",
  updated_at: "2026-12-02T10:05:00.000Z",
  web_url: "https://gitlab.example.com/team/engine/-/pipelines/900",
};

export const job = {
  allow_failure: false,
  artifacts: [
    {
      file_format: "zip",
      file_type: "archive",
      filename: "artifacts.zip",
      size: 1000,
    },
  ],
  created_at: "2026-12-02T10:00:00.000Z",
  duration: 61.5,
  failure_reason: "script_failure",
  finished_at: "2026-12-02T10:05:00.000Z",
  id: 5001,
  name: "test",
  pipeline: { id: 900 },
  ref: "fix/thing",
  stage: "test",
  started_at: "2026-12-02T10:04:00.000Z",
  status: "failed",
  web_url: "https://gitlab.example.com/team/engine/-/jobs/5001",
};

export const discussion = {
  id: "6a9c1750b37d513a43987b574953fceb50b03ce7",
  individual_note: false,
  notes: [
    {
      author: user,
      body: "Why this?",
      created_at: "2026-12-02T10:00:00.000Z",
      id: 1126,
      position: {
        new_line: 18,
        new_path: "src/a.ts",
        old_line: null,
        old_path: "src/a.ts",
      },
      resolvable: true,
      resolved: false,
      system: false,
      type: "DiffNote",
    },
  ],
};

export const issue = {
  assignees: [],
  author: user,
  closed_at: null,
  confidential: false,
  created_at: "2026-12-01T10:00:00.000Z",
  description: null,
  due_date: null,
  id: 77,
  iid: 3,
  labels: [],
  milestone: null,
  project_id: 42,
  state: "opened",
  title: "Broken",
  updated_at: "2026-12-01T10:00:00.000Z",
  user_notes_count: 0,
  web_url: "https://gitlab.example.com/team/engine/-/issues/3",
};

export const note = {
  author: user,
  body: "Looks good",
  created_at: "2026-12-02T10:00:00.000Z",
  id: 1127,
  system: false,
};

export const commit = {
  author_name: "Ada",
  id: "c2",
  short_id: "c2",
  title: "Fix",
};

export const branch = {
  commit,
  default: false,
  merged: false,
  name: "fix/thing",
  protected: false,
};

export const variable = {
  environment_scope: "*",
  key: "RELEASE",
  masked: false,
  protected: false,
  value: "1.2",
  variable_type: "env_var",
};

export const uploaded = {
  alt: "shot",
  full_path: "/-/project/42/uploads/abc/shot.png",
  markdown: "![shot](/uploads/abc/shot.png)",
  url: "/uploads/abc/shot.png",
};

/** One of connect's accounts, on the GitLab at `site`. */
export const accountAt = (
  name: string,
  site: string,
  status: "connected" | "needs_sign_in" = "connected"
) => ({
  account: name,
  account_id: `00000000-0000-4000-8000-${name.padStart(12, "0")}`,
  connected_at: "2026-01-01T00:00:00.000Z",
  default: false,
  display_name: name,
  identity: { id: "1", name },
  labels: [],
  named: true,
  scopes: [],
  service: "gitlab",
  services: ["gitlab"],
  sign_in_url: "http://127.0.0.1:3111/connect/start?service=gitlab",
  site,
  status,
});

/** The worker with these accounts of connect's, for what picks one by its host. */
export const gitlabWith = (
  answer: (sent: Sent) => Answer | ConnectFailure,
  accounts = [
    accountAt("home", "gitlab.com"),
    accountAt("work", "git.example.com"),
  ],
  {
    clicks = "off",
    state = stateStandIn("gitlab"),
    ...standIn
  }: Pick<TestLayerOptions, "caller" | "onEvent"> & {
    /** The person lets their clicks in the console change things. */
    readonly clicks?: ClicksChange;
    /** What the worker writes down; one of its own unless given. */
    readonly state?: ReturnType<typeof stateStandIn>;
  } = {}
) =>
  withConnect(
    Layer.mergeAll(
      functions.pipe(
        Layer.provide(settings.of({ ...defaults, console_changes: clicks }))
      ),
      serve(implement(listAccounts, () => Effect.succeed({ accounts }))),
      state.served
    ),
    answer,
    { account: { site: "gitlab.com" }, service: service.service, ...standIn }
  );
