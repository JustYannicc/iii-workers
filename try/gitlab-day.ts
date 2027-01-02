// A made-up gitlab.com with one project that others are in too, and connect with one account on it, for the pages' walk.
// Every write and every question it has no answer for goes to DAY_LOG, one line of JSON each. Only for a scratch engine.
import { appendFileSync } from "node:fs";

import { registerService, request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import { implement, layer, runMain, serve } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";

import { headOf, issue, note, ok, user, versionOf } from "../tests/fixtures.ts";
import { data, issueNode, list, mrNode, nodes, person, questionOf } from "../tests/items-world.ts";
import { answering, asksFolders, HEAD, mine, NAMED, P, somebody, there } from "../tests/own-world.ts";
import { fileOf, TWENTY } from "../tests/work-world.ts";

const LOG = process.env.DAY_LOG ?? "/tmp/n36-gitlab-day.log";
const log = (what: string, more: unknown) => { appendFileSync(LOG, `${JSON.stringify({ what, ...(more as object) })}\n`); };
const now = () => new Date().toISOString();

const PLACE = { archived: false, fullPath: "ada/engine", id: "gid://gitlab/Project/42", visibility: "private" };
const URL_OF = "https://gitlab.com/ada/engine/-";
const MAY = { canApprove: true, canMerge: true, createNote: true, pushToSourceBranch: true, updateMergeRequest: true };
const ada = person("ada");
const mr = { approvedBy: [] as string[], description: "Fixes the thing.\n\n![shot](/uploads/abc/shot.png)", state: "opened", title: there.title, updatedAt: "2026-12-20T10:00:00Z", versions: 1 };
type Note = { author: object; body: string; createdAt: string; id: string; position?: object | null; system: boolean };
const says = (id: number, body: string, position: object | null = null): Note => ({ author: ada, body, createdAt: now(), id: `gid://gitlab/Note/${id}`, position, system: false });
const talk: { id: string; notes: Note[]; resolvable: boolean; resolved: boolean }[] = [
  { id: "6a9c", notes: [{ ...says(1127, "Why this?"), createdAt: "2026-12-02T10:00:00Z" }], resolvable: true, resolved: false },
];
let made = 2000;
const drafts: { body: string; position: object | null }[] = [];

const job = (id: number, name: string, status: string) => ({ allowFailure: false, id: `gid://gitlab/Ci::Build/${id}`, name, stage: { name: "test" }, status, webPath: `/ada/engine/-/jobs/${id}` });
const JOBS = [job(1, "lint", "SUCCESS"), job(2, "test", "FAILED")];
const mrOf = (iid: number, over: object = {}) => mrNode(iid, { project: PLACE, sourceProject: PLACE, webUrl: `${URL_OF}/merge_requests/${iid}`, ...over } as never);
const twelve = () => mrOf(12, {
  approvalsRequired: 0, approved: mr.approvedBy.length > 0, approvedBy: nodes(...(mr.approvedBy.map(person) as never[])), author: ada, availableAutoMergeStrategies: [], description: mr.description,
  diffHeadSha: HEAD, diffRefs: { baseSha: "ba5e" }, diffStatsSummary: { additions: 20, deletions: 1, fileCount: 1 }, discussionLocked: false, forceRemoveSourceBranch: false,
  headPipeline: { jobs: { count: 2, nodes: JOBS }, status: "FAILED" }, named: { id: "gid://gitlab/Ci::Pipeline/900", jobs: { count: 2, nodes: JOBS }, ref: there.source_branch },
  milestone: { id: "gid://gitlab/Milestone/1", title: "Release 2.4" }, sourceBranch: there.source_branch, squashOnMerge: false, state: mr.state, title: mr.title, updatedAt: mr.updatedAt, userPermissions: MAY,
});
const three = () => issueNode(3, { author: ada, assignees: nodes(ada), description: "It stops after an hour.", discussionLocked: false, title: "The engine stops", userPermissions: { createNote: true, updateIssue: true }, webUrl: `${URL_OF}/issues/3` } as never);
const more = Array.from({ length: 6 }, (_, at) => mrOf(20 + at, { author: ada, title: `Smaller thing ${20 + at}`, updatedAt: `2026-12-1${at}T10:00:00Z` }));

const threads = () => talk.map(({ id, notes, ...rest }) => ({ ...rest, id: `gid://gitlab/Discussion/${id}`, notes: { nodes: notes, pageInfo: { hasNextPage: false } }, userPermissions: { resolveNote: true } }));

const asked = (sent: Sent): Answer => {
  const { query, variables } = questionOf(sent);
  if (query.includes("discussions(")) return data({ project: { item: { discussions: { nodes: query.includes("issue(") ? [] : threads(), pageInfo: { hasNextPage: false, hasPreviousPage: false } } } } } as never);
  if (query.includes("project(fullPath")) {
    if (query.includes("mergeRequest(") || query.includes("issue(")) return data({ project: { issue: three(), mergeRequest: variables.iid === "12" ? twelve() : (more.find((one) => (one as { iid: string }).iid === variables.iid) ?? null) } } as never);
  }
  const mrs = [twelve(), ...more].filter((one) => (one as { state: string }).state === "opened") as never[];
  const lists = { all: list(mrs), assignee: list([]), author: list(mrs), review: list([]) };
  const issues = { all: list([three()] as never), assignee: list([three()] as never), author: list([three()] as never), review: list([]) };
  const isIssues = /issues\s*\(/u.test(query);
  if (query.includes("projects(")) return data({ projects: { nodes: [{ fullPath: "ada/engine", ...(isIssues ? issues : lists) }] } } as never);
  if (query.includes("currentUser") || isIssues) return data({ currentUser: { username: "ada", ...lists }, ...issues } as never);
  log("unknown question", { query, variables });
  return data({});
};

const shared = ok({ ...mine, ci_config_path: "ci/all.yml", forks_count: 2 });
const rest = answering({
  [NAMED]: shared,
  [P]: shared,
  [`${P}/members/all`]: ok([user, somebody]),
  [`${P}/issues/3`]: ok({ ...issue, assignees: [user], author: user, description: "It stops after an hour." }),
  [`${P}/merge_requests/12/versions`]: ok([versionOf(1)]),
  [`${P}/merge_requests/12/versions/1`]: ok({ diffs: [fileOf(TWENTY)], state: "collected" }),
  [`${P}/milestones`]: ok([{ id: 1, title: "Release 2.4" }]),
  [`${P}/labels`]: ok([{ color: "#ff0000", name: "bug" }]),
} as never, { ...there, ...note } as never);

const written = (sent: Sent, path: string): Answer | undefined => {
  const body = (sent.body ?? {}) as Record<string, never>;
  const said = String(body.body ?? body.note ?? "");
  mr.updatedAt = now();
  const add = (words: string, position: object | null) => { made += 1; const one = says(made, words, position); talk.push({ id: `d${made}`, notes: [one], resolvable: position !== null, resolved: false }); return { ...note, body: words, id: made }; };
  const at = path.replace(`${P}/merge_requests/12`, "");
  const place = (from: unknown) => { const to = from as { new_line?: number; new_path?: string; old_path?: string } | undefined; return to === undefined ? null : { diffRefs: { headSha: headOf(1) }, filePath: to.new_path, newLine: to.new_line ?? null, newPath: to.new_path, oldLine: null, oldPath: to.old_path ?? null }; };
  if (at === "/notes") return ok(add(said, null));
  if (at === "/discussions") return ok({ id: `d${made + 1}`, individual_note: true, notes: [add(said, place(body.position))] });
  if (/^\/discussions\/[^/]+\/notes$/u.test(at)) { const one = talk.find(({ id }) => at.includes(id)); made += 1; one?.notes.push(says(made, said)); return ok({ ...note, body: said, id: made }); }
  if (/^\/discussions\/[^/]+$/u.test(at)) { const one = talk.find(({ id }) => at.includes(id)); if (one) one.resolved = String(body.resolved ?? sent.query?.resolved) === "true"; return ok({ id: one?.id ?? "", individual_note: false, notes: [note] }); }
  if (at === "/draft_notes") { drafts.push({ body: said, position: place(body.position) }); return ok({ ...note, id: 7000 + drafts.length, note: said }); }
  if (at === "/draft_notes/bulk_publish") { for (const one of drafts.splice(0)) add(one.body, one.position); return { body: null, status: 204 }; }
  if (at === "/approve") { mr.approvedBy = ["ada"]; return ok({ approved_by: [{ user }] }); }
  if (at === "/unapprove") { mr.approvedBy = []; return ok({ approved_by: [] }); }
  if (at === "/merge") { mr.state = "merged"; return ok({ ...there, state: "merged" }); }
  if (at === "") { if (body.title) mr.title = String(body.title); if (body.description) mr.description = String(body.description); if (body.state_event) mr.state = body.state_event === "close" ? "closed" : "opened"; return ok({ ...there, description: mr.description, state: mr.state, title: mr.title }); }
  return undefined;
};

const answer = (sent: Sent): Answer => {
  if (sent.path === "/api/graphql" && !asksFolders(sent.body)) return asked(sent);
  const path = sent.path === NAMED ? NAMED : sent.path.replace(`${NAMED}/`, `${P}/`);
  if (sent.method !== undefined && sent.method !== "GET" && sent.path !== "/api/graphql") {
    log("write", { body: sent.body, method: sent.method, path, query: sent.query });
    // What GitLab says to somebody who may not do it.
    if (JSON.stringify(sent.body ?? {}).includes("Not allowed")) return { body: { message: "403 Forbidden" }, status: 403 };
    const done = written(sent, path);
    if (done !== undefined) return done;
  }
  if (path.endsWith("/draft_notes")) return ok(drafts.map((one, at) => ({ id: 7001 + at, note: one.body })) as never);
  if (path.endsWith("/approvals")) return ok({ approved_by: mr.approvedBy.map(() => ({ user })) });
  if (path === `${P}/merge_requests/12`) return ok({ ...there, description: mr.description, state: mr.state, title: mr.title, web_url: `${URL_OF}/merge_requests/12` });
  if (path === `${P}/merge_requests/12/discussions`) return ok([]);
  const got = rest({ ...sent, path });
  if (got.status >= 400) log("no answer", { method: sent.method, path, query: sent.query, status: got.status });
  return got;
};

const connected = connectAccounts("gitlab");
connected.add("home");
connected.change("home", { identity: { id: "7", name: "ada" }, site: "gitlab.com" });
runMain(
  Layer.mergeAll(
    connected.layer,
    serve(
      implement(registerService, ({ id }) => Effect.succeed({ service: id, sign_in_url: "http://127.0.0.1:9/connect/start" })),
      implement(request, (given) => Effect.sync(() => {
        const got = answer(asSent(given));
        return { account: "home", body: null, content_type: "application/json", headers: {}, labels: [], redirect: null, redirect_host: null, ...got } as never;
      }))
    )
  ).pipe(Layer.provide(layer({ description: "A made-up gitlab.com, for a walk.", name: "connect", version: "0.0.0" })))
);
