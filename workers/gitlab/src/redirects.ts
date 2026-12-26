// Where GitLab sends a request on, and which paths only lead to another address. A read's answer comes
// from the GitLab that was asked, so connect is asked to follow no redirect, and one within GitLab is
// judged here: a function's own read goes on to the same thing of a renamed project (byNumber), and one
// a caller gave the path of is held to the same rules as the first address (contracts/api.ts). Pure.
import { fillPath } from "connect/path-template";
import type { RedirectedTo, ServiceCall } from "connect/service";

/** A read that a redirect asks for. */
export interface RedirectedRead {
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
}

/** Most redirects within GitLab one read follows. */
export const MOST_REDIRECTS = 5;

/**
 * What encodeURIComponent leaves as it is and GitLab does not: a release's tag in the redirect of
 * permalink/latest, and in GitLab 19.4 and older any name in that of a renamed project. A path has one form here
 * (paths.ts), and this is what GitLab writes, not a caller.
 */
const SPELLED = /%(?:2[1789A])/giu;
const inOneForm = (path: string) =>
  path.replaceAll(SPELLED, decodeURIComponent);

/** The read a redirect within GitLab asks for. A name given twice in its query has no place in ours. */
export const redirectedRead = (
  redirect: string
): RedirectedRead | undefined => {
  const at = redirect.indexOf("?");
  const given = [
    ...new URLSearchParams(at === -1 ? "" : redirect.slice(at)).entries(),
  ];
  const query = Object.fromEntries(given);
  return Object.keys(query).length === given.length
    ? { path: inOneForm(at === -1 ? redirect : redirect.slice(0, at)), query }
    : undefined;
};

/** What a path names below a project, an encoded / as good as one; undefined for any other path. */
export const belowProject = ([first, , ...below]: readonly string[]):
  | string
  | undefined => (first === "projects" ? below.join("/") : undefined);

const ELSEWHERE =
  /^releases\/(?:.+\/downloads(?:[./]|$)|permalink\/(?!latest$))/su;

/** Paths that only name another address: a release's downloads, and what follows its latest one. */
export const leadsElsewhere = (segments: readonly string[]): boolean =>
  ELSEWHERE.test(belowProject(segments) ?? "");

type Asked = Pick<ServiceCall, "params" | "path" | "query">;
type Texts = Readonly<Record<string, string>>;
const textsOf = (values: ServiceCall["query"] = {}): Texts =>
  Object.fromEntries(
    Object.entries(values).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]]
    )
  );
const PROJECT = /^\/api\/v4\/projects\/(?<number>\d+)(?=\/|$)/u;

/**
 * Where a function's own read goes on to: the same address with the project's number for its path, which
 * is where GitLab sends one for a project that was renamed or moved. That is the only redirect it makes
 * for what these functions read, and only for a path: a group or user goes by its present one, and a
 * number leads nowhere else. Any other is not followed, nor a second one: it is made anew each time a read runs.
 * https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/api/helpers.rb (find_project!)
 */
export const byNumber = ({ params, path, query }: Asked) => {
  let isFirst = true;
  return (
    to: RedirectedTo
  ): Pick<ServiceCall, "params" | "path"> | undefined => {
    const isSecond = !isFirst;
    isFirst = false;
    const project = PROJECT.exec(to.path)?.groups?.number;
    const named = textsOf(params);
    if (
      isSecond ||
      project === undefined ||
      named.project?.includes("/") !== true
    ) {
      return undefined;
    }
    const there = { ...named, project };
    const same = fillPath(path, there);
    const asked = Object.entries(textsOf(query));
    return same.ok &&
      same.path === inOneForm(to.path) &&
      asked.length === Object.keys(to.query).length &&
      asked.every(([name, value]) => to.query[name] === value)
      ? { params: there, path }
      : undefined;
  };
};
