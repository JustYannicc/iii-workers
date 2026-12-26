import {
  AnswerTooLarge,
  given,
  ServiceRefused,
  UnexpectedAnswer,
} from "connect/service";
import type { ServiceCall } from "connect/service";
// What every handler shares: where a project or group lives in the API, a page of a list, one
// GET decoded, and telling text from bytes.
import { Effect, Schema } from "effect";

import { NotOffered, TOO_LARGE } from "./contracts.ts";
import { telling } from "./items/news.ts";
import { pageAfter } from "./next-page.ts";
import { byNumber } from "./redirects.ts";
import { API, service } from "./service.ts";
import { settings } from "./settings.ts";

/** Where a request goes: a path template, and the values connect fills it in with. */
export type At = Pick<ServiceCall, "params" | "path">;
type Params = NonNullable<ServiceCall["params"]>;

/** A path that holds no value. */
export const fixedAt = (path: string): At => ({ path });

/** What lies below `above`: `rest` a template, its values in `params`. */
export const below = (above: At, rest: string, params: Params = {}): At => ({
  params: { ...above.params, ...params },
  path: `${above.path}${rest}`,
});

/** A project by id or full path: `{project}` is one segment, so group/project goes as group%2Fproject. */
export const projectAt = (project: string): At => ({
  params: { project },
  path: `${API}/projects/{project}`,
});
export const mrAt = (project: string, iid: number): At =>
  below(projectAt(project), "/merge_requests/{iid}", { iid });
/** A merge request, as every function about one names it. */
export interface Which {
  readonly account?: string | undefined;
  readonly iid: number;
  readonly project: string;
}
export const groupAt = (group: string): At => ({
  params: { group },
  path: `${API}/groups/{group}`,
});

/** The page asked for, with the per_page setting when the caller did not say. */
export const pageOf = ({
  page,
  per_page,
}: {
  readonly page?: number | undefined;
  readonly per_page?: number | undefined;
}) =>
  settings.get.pipe(
    Effect.map((current) => ({ page, per_page: per_page ?? current.perPage }))
  );

/** The list endpoint of a project's or group's items, or of the account's across GitLab. */
export const listAt = (
  items: string,
  where: {
    readonly project?: string | undefined;
    readonly group?: string | undefined;
  }
): At => {
  if (where.project !== undefined) {
    return below(projectAt(where.project), "/{items}", { items });
  }
  return where.group === undefined
    ? { params: { items }, path: `${API}/{items}` }
    : below(groupAt(where.group), "/{items}", { items });
};

/** The names of the fields given, for a wide event: which fields changed, never their values. */
export const givenKeys = (body: Readonly<Record<string, unknown>>) =>
  Object.entries(body)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
    .join(",");

type Query = Readonly<Record<string, string | number | boolean | undefined>>;

/**
 * One GET as the account, its answer with the headers connect passes back. Every function's own read of
 * GitLab's API goes this way: it follows only where a project has gone (redirects.ts). A file does not,
 * which GitLab may keep at another host (`service.download`).
 */
export const read = (
  asked: Pick<ServiceCall, "accept" | "account" | "query"> & At
) =>
  Effect.suspend(() =>
    service.sendHeldWithHeaders(
      { ...asked, method: "GET", redirects: "none" },
      byNumber(asked)
    )
  );

/**
 * One request as the account that changes something. It is answered at the address it names, so it follows
 * no redirect; the failure then says that nobody can tell whether the change was made. Pages that show it
 * hear of it, also when it only may have been.
 */
export const change = (
  asked: Pick<ServiceCall, "account" | "body" | "bytes" | "query"> &
    At & { readonly method: "DELETE" | "PATCH" | "POST" | "PUT" }
) =>
  service
    .send({ ...asked, redirects: "none" })
    .pipe(telling(asked.account, asked));

/** One GET as the account, decoded with the schema. */
export const get = <A>(
  account: string | undefined,
  where: At,
  schema: Schema.Codec<A, unknown>,
  query?: Query
) =>
  read({ account, ...where, query }).pipe(
    Effect.map(({ body }) => body),
    service.as(schema)
  );

/**
 * Follow GitLab's next link, even on a short page. Without a next link, a full
 * page needs one more request to tell whether the list is complete.
 */
export const getPage = <A>(
  account: string | undefined,
  where: At,
  item: Schema.Codec<A, unknown>,
  query: Query & {
    readonly page?: number | undefined;
    readonly per_page: number;
  }
) =>
  read({ account, ...where, query }).pipe(
    Effect.flatMap(({ body, headers }) =>
      Effect.gen(function* readPage() {
        const items = yield* Effect.succeed(body).pipe(
          service.as(Schema.Array(item))
        );
        const next_page = pageAfter(headers, query, items.length);
        if (next_page === undefined) {
          return yield* new UnexpectedAnswer({
            reason:
              "GitLab returned invalid paging headers or the next page cannot be represented as a single later page number",
            service: "GitLab",
          });
        }
        return { headers, items, next_page };
      })
    )
  );

/** How many pages of a list are read at most. */
const PAGES = 10;

/**
 * Read a whole list, such as a pipeline's jobs or a commit's files. GitLab can omit Link on a full page,
 * so check the following page unless the request limit has been reached.
 */
export const everyPage = <A>(
  account: string | undefined,
  where: At,
  schema: Schema.Codec<A, unknown>,
  query: Query = {}
) =>
  Effect.gen(function* allPages() {
    const items: A[] = [];
    let page = 1;
    for (let turn = 0; turn < PAGES; turn += 1) {
      const found = yield* getPage(account, where, schema, {
        ...query,
        page,
        per_page: 100,
      });
      items.push(...found.items);
      if (found.next_page === null) {
        return { items, more: false };
      }
      page = found.next_page;
    }
    return { items, more: true };
  });

/** One write as the account, decoded with the schema. Fields left undefined are not sent. */
export const write = <A>(
  account: string | undefined,
  method: "POST" | "PUT",
  where: At,
  schema: Schema.Codec<A, unknown>,
  body?: Readonly<Record<string, unknown>>
) =>
  change({
    account,
    body:
      body === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(body).filter(([, value]) => value !== undefined)
          ),
    method,
    ...where,
  }).pipe(service.as(schema));

/** The same refusal with its reason in words; all else it says stays. */
export const reworded = (refused: ServiceRefused, reason: string) =>
  new ServiceRefused({
    ...given({
      code: refused.code,
      redirected_to: refused.redirected_to,
      retry_after: refused.retry_after,
    }),
    reason,
    service: refused.service,
    status: refused.status,
  });

/** Labels as GitLab takes them: one comma-separated string. */
export const joined = (labels: readonly string[] | undefined) =>
  labels?.join(",");

/** CI/CD variables as GitLab takes them: a list of key and value. */
export const variablesOf = (
  variables: Readonly<Record<string, string>> | undefined
) =>
  variables === undefined
    ? undefined
    : Object.entries(variables).map(([key, value]) => ({ key, value }));

// Its byte order mark is a part of a file.
const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Bytes as text when they are UTF-8 text, else as they came, base64. */
export const textOrBase64 = (base64: string) => {
  try {
    const text = strict.decode(Buffer.from(base64, "base64"));
    if (!text.includes("\0")) {
      return { content: text, encoding: "text" as const };
    }
  } catch {
    // Not UTF-8: handed on as bytes.
  }
  return { content: base64, encoding: "base64" as const };
};

const TEXT =
  /^(?:text\/|application\/(?:json|xml|yaml|javascript)\b|[\w.-]+\/[\w.+-]+\+(?:json|xml|yaml)\b)/iu;
/**
 * Whether bytes were lost where an answer was read as text: it holds the sign that stands for those that
 * are no character, and is not called a text. One that is may be a log in another encoding, unless a NUL
 * says otherwise.
 */
export const isDamaged = (
  text: string,
  content_type: string | null | undefined
) =>
  text.includes("\uFFFD") &&
  (text.includes("\0") || !TEXT.test(content_type ?? ""));

// eslint-disable-next-line no-control-regex -- terminal colour codes are what is removed
const COLOURS = /\u001B\[[0-9;?]*[A-Za-z]/gu;
// GitLab's collapsible sections: section_start:<time>:<name>[options]\r before the header.
const SECTIONS = /section_(?:start|end):\d+:[^\r\n]*?\r/gu;

/**
 * A job's log as a person reads it on the job's page: without colours and section markers, and
 * each line as it last showed when a progress bar rewrote it with \r.
 */
export const logLines = (raw: string): string[] => {
  const lines = raw
    .replaceAll(COLOURS, "")
    .replaceAll(SECTIONS, "")
    .split("\n")
    .map((line) => line.split("\r").findLast((part) => part !== "") ?? "");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
};

/** An answer larger than connect hands on, as NotOffered naming the setting that lets it through. */
export const tooLarge =
  (capability: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>) =>
    self.pipe(
      Effect.mapError((failure) =>
        failure instanceof AnswerTooLarge
          ? new NotOffered({ capability, ...TOO_LARGE })
          : failure
      )
    );
