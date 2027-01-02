// The rest of GitLab's REST API: any read, and the writes whose effect stands in api-table.ts.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { TABLE } from "../api-table.ts";
import { NOT_CANONICAL, wrongWrite, writeLine } from "../api-writes.ts";
import { segmentsOf } from "../paths.ts";
import { belowProject, leadsElsewhere } from "../redirects.ts";
import { asking, AskFailure, closed } from "./asking.ts";
import { HELD_REPORTS } from "./file-download.ts";
import { Refusal } from "./planned.ts";
import { account, optional } from "./shapes.ts";

/** Whether a segment is this word, with whatever ending: GitLab takes any for a format and drops it. */
const isCalled = (word: string, segment: string) =>
  segment === word || segment.startsWith(`${word}.`);

/**
 * Endpoints that hand over secrets whole rather than in a field: a project's secure files (signing
 * keys, keystores) and its Terraform state, which routinely holds provider credentials. GitLab takes
 * any ending for a format and drops it. A file or a branch of the same name lies deeper.
 */
const SECRETS_WHOLE =
  /^(?:secure_files(?:\.[^/]*)?\/.+\/download(?:[./]|$)|terraform(?:\.[^/]*)?\/state(?:[./]|$))/su;

/** Such an endpoint, or a path whose first part holds more than its name, which no caller needs. */
const holdsSecretsWhole = (segments: readonly string[]) =>
  segments[0]?.startsWith("projects/") === true ||
  SECRETS_WHOLE.test(belowProject(segments) ?? "");

/**
 * One file a build left behind, by the job's number or a branch's latest, or their list, with whatever
 * ending. They have functions of their own, which a deployment can keep from agents: a build can leave a
 * file of secrets. All of them at once, and one report by file_type, lie at /artifacts itself, whose zip
 * api.ts refuses.
 */
const BUILD_FILES = /^jobs(?:\.[^/]*)?\/(?:[^/]+\/)?artifacts(?:\.[^/]*)?\/./su;

/** The PIN by which GitLab's support knows the person: the account's own, or a user's for an admin. */
const isSupportPin = ([first = "", ...rest]: readonly string[]) =>
  ["user", "users"].includes(first) &&
  rest.some((segment) => isCalled("support_pin", segment));

const wrongPath = (path: string) => {
  const segments = segmentsOf(path);
  if (segments === undefined) {
    return NOT_CANONICAL;
  }
  if (isSupportPin(segments)) {
    return "the support PIN proves to GitLab's support who the person is: they read it in GitLab";
  }
  if (leadsElsewhere(segments)) {
    return "a release's downloads lead to another address: gitlab::release::view reads the release, and its links are under /releases/{tag}/assets/links";
  }
  if (BUILD_FILES.test(belowProject(segments) ?? "")) {
    return "what a build left behind has functions of its own: gitlab::job::artifact and gitlab::job::artifacts by a job's number, gitlab::job::latest-artifacts by a branch and the job's name";
  }
  return holdsSecretsWhole(segments)
    ? "secure files and Terraform state hold secrets whole, and a secret never reaches an agent: read them in GitLab"
    : undefined;
};

/** A path of GitLab's REST API in its one canonical form (paths.ts). */
const RestPath = Schema.String.annotate({
  description:
    "A path of GitLab's REST API, such as /api/v4/projects/group%2Fproject/wikis, each part as encodeURIComponent gives it and no other way. No ? or #: a query string goes in query.",
});

const ApiAnswer = Schema.Struct({
  body: Schema.Unknown.annotate({
    description: "GitLab's answer: JSON, text, or null when it was empty.",
  }),
  headers: Schema.Record(Schema.String, Schema.String).annotate({
    description:
      "link names the next page; the rate limits; never a credential.",
  }),
  status: Schema.Int.annotate({
    description:
      "GitLab's HTTP status. 304 to a write says that it was so already, such as a star on a starred project: nothing changed, and nothing has to be done.",
  }),
});
/** The name of a query parameter as GitLab reads it: brackets around it or behind it name the same one. */
const nameOf = (key: string) =>
  key.replaceAll(/[[\]]/gu, "").trim().toLowerCase();

/** A job's report by its type: the ones gitlab::file::download refuses are refused here too. */
const wrongQuery = (query: Readonly<Record<string, string>>) => {
  const held = Object.entries(query)
    .filter(([key]) => nameOf(key) === "file_type")
    .flatMap(([, value]) =>
      HELD_REPORTS.filter((report) => report === value.trim().toLowerCase())
    );
  return held.length === 0
    ? undefined
    : `a ${held.join(", ")} report can hold secrets, and a secret never reaches an agent: a person opens it in GitLab, among the job's artifacts`;
};

const Query = optional(
  Schema.Record(Schema.String, Schema.String).check(
    Schema.makeFilter(
      (query: Readonly<Record<string, string>>) => wrongQuery(query) ?? true
    )
  ),
  "Query parameters, as text. With file_type, a job's api_fuzzing, dast, dotenv, junit, sarif and secret_detection reports are not offered."
);

export const apiGet = defineFunction({
  title: "Read anything else in GitLab",
  description:
    "Reads anything GitLab's REST API has that no other gitlab function reads, such as wikis, snippets, environments, deployments or packages. Fields that hold a credential or a CI/CD variable's value come back blanked, and so does a token inside a text or an address; secure files, Terraform state, a release's downloads, a job's artifacts (gitlab::job::artifact, gitlab::job::artifacts, gitlab::job::latest-artifacts), a pipeline's test_report, what a security scan found and the support PIN are not offered. For files (packages, uploads, LFS files, avatars, a job's reports) use gitlab::file::download, for an export gitlab::export::download: one whose bytes text cannot hold is refused here, unless GitLab calls it a text, and so is one GitLab keeps at another host.",
  error: Refusal,
  id: "gitlab::api::get",
  input: closed(
    Schema.Struct({
      account,
      path: RestPath.check(
        Schema.makeFilter((path: string) => wrongPath(path) ?? true)
      ),
      query: Query,
    })
  ),
  output: ApiAnswer,
  readOnly: true,
});

export const { contract: api, describe: describeApi } = asking({
  title: "Change anything else in GitLab",
  description:
    "Sends one write to GitLab's REST API as the account, for what no other gitlab function does: wiki pages, labels, milestones, boards, badges, releases, tags, snippets, environments, packages, pipeline schedules, feature flags switched, reactions, following, time tracking, issue links, draft comments, editing and deleting comments, and the like. Only the writes its README lists go out, since a person can only agree to an effect somebody knows; any other fails, saying what to do instead. A project or group is named in the path, never by number, and a project's path changes only what is its own.",
  error: AskFailure,
  id: "gitlab::api",
  inputNames: () =>
    TABLE.flatMap(({ fields, named }) => [
      ...Object.keys(fields),
      ...named.map(({ thing }) => thing),
    ]),
  input: Schema.Struct({
    account,
    body: optional(
      Schema.Json,
      "The write's fields, as an object; one it does not take is refused by name."
    ),
    method: Schema.Literals(["POST", "PUT", "DELETE"]),
    now: optional(
      Schema.Record(Schema.String, Schema.String),
      'What each number in the path stands for, as GitLab has it now, such as {"milestone": "Q3"} for /milestones/7. A call without it is told what to give. The person reads it when approving, and nothing changes when it is another.'
    ),
    path: RestPath,
  }),
  line: writeLine,
  output: Schema.Struct({
    ...ApiAnswer.fields,
    before: optional(
      Schema.Unknown,
      "What was changed or deleted, as GitLab had it just before."
    ),
  }),
  wrong: wrongWrite,
});
