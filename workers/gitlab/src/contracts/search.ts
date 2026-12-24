/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Search across GitLab, a group or a project; releases; and any other endpoint of GitLab's API.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Issue } from "./issues.ts";
import { MergeRequest } from "./mrs.ts";
import { Refusal } from "./planned.ts";
import { Project } from "./repos.ts";
import {
  account,
  Commit,
  Failure,
  GroupId,
  maybe,
  optional,
  paging,
  ProjectId,
  Ref,
  User,
  NextPage,
} from "./shapes.ts";

const where = {
  account,
  group: optional(GroupId, "Search only this group, its subgroups too."),
  project: optional(ProjectId, "Search only this project."),
  query: Schema.NonEmptyString.annotate({ description: "What to look for." }),
  ...paging,
};
const within = Schema.makeFilter(
  ({ group, project }: { group?: string; project?: string }) =>
    group === undefined || project === undefined
      ? true
      : "give group or project, not both"
);

export const CodeHit = Schema.Struct({
  data: Schema.String.annotate({
    description: "The matching lines and a few around them.",
  }),
  path: Schema.String,
  project_id: Schema.Int,
  ref: Schema.String,
  startline: Schema.Int.annotate({ description: "The line data starts at." }),
});

export const searchCode = defineFunction({
  description:
    "Searches the code of GitLab repositories. Within a project it works on every GitLab; across a group or all of GitLab only where the instance has advanced or exact code search.",
  error: Failure,
  id: "gitlab::search::code",
  input: Schema.Struct({
    ...where,
    ref: optional(
      Schema.NonEmptyString,
      "Within a project: search this branch or tag."
    ),
  }).check(within),
  output: Schema.Struct({
    hits: Schema.Array(CodeHit),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const searchIssues = defineFunction({
  description: "Searches GitLab issues by words in their title or description.",
  error: Failure,
  id: "gitlab::search::issues",
  input: Schema.Struct(where).check(within),
  output: Schema.Struct({
    issues: Schema.Array(Issue),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const searchMrs = defineFunction({
  description:
    "Searches GitLab merge requests by words in their title or description.",
  error: Failure,
  id: "gitlab::search::mrs",
  input: Schema.Struct(where).check(within),
  output: Schema.Struct({
    merge_requests: Schema.Array(MergeRequest),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const searchRepos = defineFunction({
  description: "Searches GitLab projects by name, across GitLab or in a group.",
  error: Failure,
  id: "gitlab::search::repos",
  input: Schema.Struct({
    account,
    group: optional(GroupId, "Search only this group, its subgroups too."),
    query: Schema.NonEmptyString.annotate({ description: "What to look for." }),
    ...paging,
  }),
  output: Schema.Struct({
    projects: Schema.Array(Project),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const searchCommits = defineFunction({
  description:
    "Searches commit messages. Within a project it works on every GitLab; across a group or all of GitLab only with advanced search.",
  error: Failure,
  id: "gitlab::search::commits",
  input: Schema.Struct(where).check(within),
  output: Schema.Struct({
    commits: Schema.Array(Commit),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const Release = Schema.Struct({
  author: maybe(User),
  created_at: Schema.String,
  description: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  released_at: Schema.String,
  tag_name: Schema.String,
  upcoming_release: Schema.optionalKey(Schema.Boolean),
});

export const listReleases = defineFunction({
  description: "Lists a GitLab project's releases, newest first.",
  error: Failure,
  id: "gitlab::release::list",
  input: Schema.Struct({ account, project: ProjectId, ...paging }),
  output: Schema.Struct({
    releases: Schema.Array(Release),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const viewRelease = defineFunction({
  description: "Reads one GitLab release by its tag, with its notes.",
  error: Failure,
  id: "gitlab::release::view",
  input: Schema.Struct({
    account,
    project: ProjectId,
    tag: Ref.annotate({ description: "The release's tag." }),
  }),
  output: Release,
  readOnly: true,
});

/**
 * A path the URL parser leaves as it is: no dot segments in any spelling (.., .%2e, %2e.), no
 * backslashes, no query, and no % that begins no character, so every part can be read. Connect sends a token anywhere on the account's origin, so a path that
 * normalises elsewhere would carry it out of the API.
 */
const settled = (path: string) => {
  try {
    return (
      new URL(path, "https://gitlab.example.com").pathname === path &&
      decodeURIComponent(path) !== ""
    );
  } catch {
    return false;
  }
};
const pathOf = (pattern: RegExp, description: string) =>
  Schema.String.check(
    Schema.isPattern(pattern),
    Schema.makeFilter(
      (path: string) =>
        (settled(path) && !path.includes("\\")) ||
        "a path may not hold . or .. parts, a backslash or a % that begins no character"
    )
  ).annotate({ description });

/** A path's parts after /api/v4/, each decoded once; none of one that `settled` refuses. */
const partsOf = (path: string) =>
  settled(path)
    ? path
        .split("/")
        .slice(3)
        .map((part) => decodeURIComponent(part))
    : [];

/** What a path names below a project, an encoded / as good as one; undefined for any other path. */
const belowProject = (path: string) => {
  const [first, , ...below] = partsOf(path);
  return first === "projects" ? below.join("/") : undefined;
};

/** A path whose first part holds more than its name: no way to write one that GitLab's docs know. */
const isRunTogether = (path: string) =>
  partsOf(path)[0]?.startsWith("projects/") === true;

/**
 * Endpoints that hand over secrets whole rather than in a field: a project's secure files (signing
 * keys, keystores) and its Terraform state, which routinely holds provider credentials. GitLab takes
 * any ending for a format and drops it. A file or a branch of the same name lies deeper.
 */
const SECRETS_WHOLE =
  /^(?:secure_files(?:\.[^/]*)?\/.+\/download(?:[./]|$)|terraform(?:\.[^/]*)?\/state(?:[./]|$))/su;
const holdsSecretsWhole = (path: string) =>
  isRunTogether(path) || SECRETS_WHOLE.test(belowProject(path) ?? "");
const noSecretsWhole = Schema.makeFilter(
  (path: string) =>
    !holdsSecretsWhole(path) ||
    "secure files and Terraform state hold secrets whole, and a secret never reaches an agent: read them in GitLab"
);

/** Paths that only name another address: a release's downloads, and what follows its latest one. */
const ELSEWHERE =
  /^releases\/(?:.+\/downloads(?:[./]|$)|permalink\/(?!latest$))/su;
const leadsElsewhere = (path: string) =>
  ELSEWHERE.test(belowProject(path) ?? "");
const noElsewhere = Schema.makeFilter(
  (path: string) =>
    !leadsElsewhere(path) ||
    "a release's downloads lead to another address: gitlab::release::view reads the release, and its links are under /releases/{tag}/assets/links"
);

const RestPath = pathOf(
  /^\/api\/v4\/[^?#]*$/u,
  "A path of GitLab's REST API, such as /api/v4/projects/group%2Fproject/wikis, with ids passed through encodeURIComponent. No ? or #: a query string does not pass through the path, it goes in query. No // and no trailing /."
).check(noSecretsWhole, noElsewhere);
const ApiPath = pathOf(
  /^\/api\/(?:v4\/[^?#]*|graphql)$/u,
  "A path of GitLab's REST API, such as /api/v4/projects/group%2Fproject/wikis, with ids passed through encodeURIComponent; or /api/graphql. Not secure files, Terraform state or a release's downloads. No ? or #: a query string does not pass through the path, it goes in query. No // and no trailing /."
).check(noSecretsWhole, noElsewhere);

const ApiAnswer = Schema.Struct({
  body: Schema.Unknown.annotate({
    description: "GitLab's answer: JSON, text, or null when it was empty.",
  }),
  headers: Schema.Record(Schema.String, Schema.String).annotate({
    description:
      "link names the next page; the rate limits; never a credential.",
  }),
  status: Schema.Int,
});
const Query = optional(
  Schema.Record(Schema.String, Schema.String),
  "Query parameters, as text."
);

export const apiGet = defineFunction({
  description:
    "Reads anything GitLab's REST API has that no other gitlab function reads, such as wikis, snippets, environments, deployments or packages. Fields that hold a credential or a CI/CD variable's value come back blanked; GraphQL needs gitlab::api, and secure files, Terraform state and a release's downloads are not offered.",
  error: Refusal,
  id: "gitlab::api::get",
  input: Schema.Struct({
    account,
    path: RestPath,
    query: Query,
  }),
  output: ApiAnswer,
  readOnly: true,
});

export const api = defineFunction({
  description:
    "Sends any request to GitLab's REST or GraphQL API as the account, for what no other gitlab function does. It can change anything the account can. A GraphQL query that selects a field which can hold a credential (value, or a name ending in token, secret, password, apiKey or another credential's), under any alias, fails with NotOffered before it is sent; so does a path spelled to slip past what connect withholds.",
  error: Refusal,
  id: "gitlab::api",
  input: Schema.Struct({
    account,
    body: optional(Schema.Unknown, "Sent as JSON."),
    method: Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    path: ApiPath,
    query: Query,
  }),
  output: ApiAnswer,
});
