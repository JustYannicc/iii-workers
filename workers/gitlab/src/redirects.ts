// Where GitLab sends a request on, and which paths only lead to another address. A redirect is held to
// the same rules as the first address, so connect is asked not to follow one within GitLab, and what it
// names is judged here and in contracts/api.ts as if the caller had asked for it. Pure.

/** A read that a redirect asks for. */
export interface RedirectedRead {
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
}

/** Most redirects within GitLab one read follows. */
export const MOST_REDIRECTS = 5;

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
    ? { path: at === -1 ? redirect : redirect.slice(0, at), query }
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
