import { withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
// GitLab's answers as its REST API documentation shows them, trimmed, and the worker on a
// stand-in for connect. No engine, no connect, no GitLab.
import { Layer, Schema } from "effect";

import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const defaults = Schema.decodeUnknownSync(settings.schema)({});

/** The worker with connect standing in, at an account on the given GitLab address. */
export const gitlab = (
  answer: Answer | ConnectFailure | ((sent: Sent) => Answer | ConnectFailure),
  options: { readonly site?: string; readonly logLines?: number } = {}
) =>
  withConnect(
    functions.pipe(Layer.provide(settings.of({ ...defaults, ...options }))),
    answer,
    {
      account: { site: options.site ?? "gitlab.example.com" },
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
  default_branch: "main",
  description: null,
  id: 42,
  last_activity_at: "2026-12-01T10:00:00.000Z",
  name: "engine",
  path_with_namespace: "team/engine",
  runners_token: "GR1348941-a-secret",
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
  id: 1001,
  iid: 12,
  labels: ["bug"],
  merged_at: null,
  project_id: 42,
  reviewers: [],
  sha: "abc123",
  source_branch: "fix/thing",
  state: "opened",
  target_branch: "main",
  title: "Fix the thing",
  updated_at: "2026-12-02T10:00:00.000Z",
  user_notes_count: 2,
  web_url: "https://gitlab.example.com/team/engine/-/merge_requests/12",
};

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
