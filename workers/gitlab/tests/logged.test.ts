// What a call leaves in the engine's logs: no path, branch, file, title, text, key or search, whether it
// ran, was refused by GitLab or found something else than the person read.
import assert from "node:assert/strict";

import type { WideEvent } from "evlog";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import {
  allowShownWhole,
  branch,
  commit,
  fromSession,
  gate,
  gitlab,
  issue,
  mergeRequest,
  ok,
  SESSION,
  variable,
} from "./fixtures.ts";

const WORD = "quokka";
const at = { project: "team/engine" };
const named = { ...at, iid: 3, title_now: WORD };

interface Logged {
  readonly events: () => Promise<string>;
  readonly id: string;
}
/** One call on GitLab's answer, approved where it asks, and everything its events hold. */
const logged = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  body: Parameters<typeof ok>[0],
  allow: (spec: typeof contract, given: I) => void = (spec, given) => {
    gate.allow(spec, given, SESSION);
  }
): Logged => ({
  events: async () => {
    const events: WideEvent[] = [];
    gate.clear();
    allow(contract, input);
    const { run } = gitlab(ok(body), {
      onEvent: (event) => {
        events.push(event);
      },
    });
    await run(call(contract, input, fromSession));
    return JSON.stringify(events);
  },
  id: contract.id,
});

const CALLS = [
  logged(
    contracts.api,
    {
      body: { description: WORD },
      method: "PUT",
      path: `/api/v4/projects/team%2Fengine/labels/${WORD}`,
    },
    { name: WORD }
  ),
  logged(
    contracts.api,
    {
      method: "DELETE",
      now: { milestone: WORD },
      path: "/api/v4/projects/team%2Fengine/milestones/7",
    },
    { title: `Other ${WORD}` }
  ),
  logged(
    contracts.apiGet,
    {
      path: `/api/v4/projects/team%2Fengine/wikis/${WORD}`,
      query: { search: WORD },
    },
    {}
  ),
  logged(
    contracts.createBranchAny,
    { ...at, name: WORD, ref: `${WORD}/a` },
    branch
  ),
  logged(contracts.deleteBranch, { ...at, name: WORD }, branch),
  logged(
    contracts.commitFilesAny,
    {
      ...at,
      actions: [{ action: "create", content: WORD, file_path: `${WORD}.md` }],
      branch: WORD,
      message: WORD,
    },
    commit,
    allowShownWhole
  ),
  logged(
    contracts.createUpload,
    {
      ...at,
      base64: "aGk=",
      can_open: "whoever_sees_the_project",
      content_type: "text/plain",
      filename: WORD,
    },
    {}
  ),
  logged(
    contracts.setVariable,
    { ...at, key: WORD, replaces: true, value: WORD },
    variable
  ),
  logged(contracts.deleteVariable, { ...at, key: WORD }, variable),
  logged(
    contracts.createIssueAny,
    { ...at, description: WORD, title: WORD },
    issue
  ),
  logged(
    contracts.editIssueAny,
    { ...named, title: `New ${WORD}` },
    { ...issue, title: WORD }
  ),
  logged(
    contracts.createMrAny,
    { ...at, source_branch: WORD, target_branch: WORD, title: WORD },
    mergeRequest
  ),
  logged(
    contracts.mergeMrAny,
    { ...named, checks: "none", into: WORD, remove_source_branch: true },
    { ...mergeRequest, target_branch: WORD, title: WORD }
  ),
  logged(contracts.listMembers, { ...at, search: WORD }, [
    { access_level: 30, id: 8, name: WORD, username: WORD, web_url: WORD },
  ]),
  logged(contracts.viewMember, { ...at, username: WORD }, []),
  logged(
    contracts.addMember,
    {
      ...at,
      expires_at: null,
      name_now: WORD,
      role: "guest",
      user_id: 8,
      username: WORD,
    },
    [{ id: 8, name: WORD, username: WORD, web_url: WORD }]
  ),
  logged(
    contracts.removeMember,
    {
      ...at,
      name_now: WORD,
      role_now: "guest",
      through_groups: "none",
      user_id: 8,
      username: WORD,
      visibility: "private",
    },
    [{ id: 8, name: `Other ${WORD}`, username: WORD, web_url: WORD }]
  ),
  logged(
    contracts.createInvitation,
    {
      ...at,
      email: `${WORD}@example.com`,
      expires_at: null,
      role: "guest",
    },
    []
  ),
  logged(
    contracts.denyRequest,
    { ...at, name_now: WORD, user_id: 8, username: WORD },
    [{ id: 8, name: WORD, username: WORD, web_url: WORD }]
  ),
  logged(contracts.viewRules, { ...at, name: WORD }, {}),
  logged(
    contracts.protectBranchAny,
    {
      ...at,
      allow_force_push: false,
      covers_default: false,
      merge: "nobody",
      name: WORD,
      other_rules: [],
      push: "nobody",
    },
    {}
  ),
  logged(contracts.createProject, { name: WORD, path: "x" }, {}),
  logged(
    contracts.editProjectAny,
    {
      ...at,
      description: WORD,
      name_now: WORD,
      new_topics: [WORD],
      topics: [WORD],
      topics_now: [],
    },
    { ...mergeRequest, name: WORD }
  ),
  logged(contracts.runPipeline, { ...at, ref: WORD }, {}),
  logged(contracts.listPipelines, { ...at, ref: WORD }, []),
  logged(contracts.jobArtifact, { ...at, job_id: 1, path: WORD }, {}),
  logged(contracts.downloadRepo, { ...at, ref: WORD }, {}),
  logged(contracts.listRepos, { search: WORD }, []),
  logged(contracts.listTree, { ...at, path: WORD, ref: WORD }, []),
  logged(contracts.readFile, { ...at, path: WORD, ref: WORD }, {}),
  logged(contracts.compareRefs, { ...at, from: WORD, to: WORD }, {}),
  logged(contracts.listBranches, { ...at, search: WORD }, []),
  logged(contracts.listCommits, { ...at, path: WORD, ref: WORD }, []),
  logged(contracts.viewCommit, { ...at, sha: WORD }, {}),
  logged(contracts.viewRelease, { ...at, tag: WORD }, {}),
  logged(contracts.searchCode, { ...at, query: WORD, ref: WORD }, []),
];

for (const [index, one] of CALLS.entries()) {
  test(`${index + 1}. ${one.id} logs its project and none of a person's words`, async () => {
    const events = await one.events();
    assert.match(events, /"gitlab":/u);
    assert.ok(!events.includes(WORD), events);
  });
}

test("gitlab::api logs the entry of its list, by its template", async () => {
  const [api] = CALLS;
  assert.match(
    (await api?.events()) ?? "",
    /"entry":"\/projects\/\{project\}\/labels\/\{label\}"/u
  );
});
