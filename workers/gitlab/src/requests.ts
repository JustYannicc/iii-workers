import { AnswerTooLarge, UnexpectedAnswer } from "connect/service";
import type { ServiceCall } from "connect/service";
// What every handler shares: where a project or group lives in the API, a page of a list, one
// GET decoded, and telling text from bytes.
import { Effect, Schema } from "effect";

import { NotOffered, TOO_LARGE } from "./contracts.ts";
import { API, service, WITHHELD } from "./service.ts";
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

/** One GET as the account, decoded with the schema. */
export const get = <A>(
  account: string | undefined,
  where: At,
  schema: Schema.Codec<A, unknown>,
  query?: Query
) =>
  service
    .send({ account, method: "GET", ...where, query })
    .pipe(service.as(schema));

/** One entry of a `link` header: its address and its relation types, lowercased. */
interface LinkEntry {
  readonly url: string;
  readonly rels: readonly string[];
}

const SPACE = /\s/u;
const TOKEN_END = /[\s;,=]/u;

/** Skip spaces from `at`. */
const pastSpaces = (text: string, at: number) => {
  let i = at;
  while (i < text.length && SPACE.test(text.charAt(i))) {
    i += 1;
  }
  return i;
};

/** A quoted parameter value from the `"` at `at`: its text and where it ends, or null when unclosed. */
const quoted = (text: string, at: number) => {
  let value = "";
  let i = at + 1;
  while (i < text.length) {
    const c = text.charAt(i);
    if (c === '"') {
      return { end: i + 1, value };
    }
    if (c === "\\") {
      i += 1;
    }
    value += text.charAt(i);
    i += 1;
  }
  return null;
};

/** A token from `at` up to a space, `;`, `,` or `=`. */
const token = (text: string, at: number) => {
  let i = at;
  while (i < text.length && !TOKEN_END.test(text.charAt(i))) {
    i += 1;
  }
  return { end: i, value: text.slice(at, i) };
};

/** One entry's parameters from `at`: its relation types and where the entry ends, or null. */
const parameters = (text: string, at: number) => {
  const rels: string[] = [];
  let i = pastSpaces(text, at);
  while (i < text.length && text.charAt(i) !== ",") {
    if (text.charAt(i) !== ";") {
      return null;
    }
    const name = token(text, pastSpaces(text, i + 1));
    i = pastSpaces(text, name.end);
    let value = "";
    if (text.charAt(i) === "=") {
      i = pastSpaces(text, i + 1);
      const read = text.charAt(i) === '"' ? quoted(text, i) : token(text, i);
      if (read === null) {
        return null;
      }
      ({ value } = read);
      i = pastSpaces(text, read.end);
    }
    if (name.value.toLowerCase() === "rel") {
      rels.push(...value.toLowerCase().split(SPACE).filter(Boolean));
    }
  }
  return { end: i, rels };
};

/**
 * The entries of a `link` header (RFC 8288), read once from left to right: `<url>; name=value`,
 * values quoted or not, entries apart by commas. Null when it does not read as one.
 */
const linkEntries = (header: string): LinkEntry[] | null => {
  const entries: LinkEntry[] = [];
  let i = 0;
  while (i < header.length) {
    i = pastSpaces(header, i);
    if (header.charAt(i) === ",") {
      i += 1;
      continue;
    }
    if (i >= header.length) {
      break;
    }
    const close = header.indexOf(">", i);
    if (header.charAt(i) !== "<" || close === -1) {
      return null;
    }
    const read = parameters(header, close + 1);
    if (read === null) {
      return null;
    }
    entries.push({ rels: read.rels, url: header.slice(i + 1, close) });
    i = read.end;
  }
  return entries;
};

const PAGE = /^[1-9]\d{0,8}$/u;

/**
 * The page after `asked`, as the answer's `link` header names it in its rel="next" entry; null
 * when it names none, which is the last page. A next page it names but this worker cannot read (no
 * `page`, a keyset cursor, a page that does not move forward) or a header that does not read is
 * `undefined`: never taken for the last page.
 */
const nextPageIn = (
  link: string | undefined,
  asked: number
): number | null | undefined => {
  if (link === undefined) {
    return null;
  }
  const entries = linkEntries(link);
  if (entries === null) {
    return undefined;
  }
  const next = entries.find(({ rels }) => rels.includes("next"));
  if (next === undefined) {
    return null;
  }
  // check-public: allow-next-line a placeholder base, never fetched
  const base = "https://gitlab.example.com";
  const page = URL.canParse(next.url, base)
    ? new URL(next.url, base).searchParams.get("page")
    : null;
  const number = page !== null && PAGE.test(page) ? Number(page) : undefined;
  return number !== undefined && number > asked ? number : undefined;
};

/**
 * One page of a list as the account, decoded with the item's schema, and the number of the page
 * after it (null on the last), as GitLab's `link` header names it. A next page named but
 * unreadable fails as `UnexpectedAnswer`, so a caller never stops early unknowing.
 */
export const getPage = <A>(
  account: string | undefined,
  where: At,
  item: Schema.Codec<A, unknown>,
  query: Query & { readonly page?: number | undefined } = {}
) =>
  service.sendWithHeaders({ account, method: "GET", ...where, query }).pipe(
    Effect.flatMap(({ body, headers }) =>
      Effect.gen(function* readPage() {
        const items = yield* Effect.succeed(body).pipe(
          service.as(Schema.Array(item))
        );
        const next_page = nextPageIn(headers.link, query.page ?? 1);
        if (next_page === undefined) {
          return yield* new UnexpectedAnswer({
            reason:
              "GitLab named a next page this worker cannot read: its link header has no plain page number after this one",
            service: "GitLab",
          });
        }
        return { items, next_page };
      })
    )
  );

/**
 * Every item of a list GitLab pages, up to `pages` pages of 100, following the next page GitLab
 * names: a pipeline's jobs or a commit's files, where a caller wants all of them. `more` says
 * whether GitLab named a page after the last one read.
 */
export const everyPage = <A>(
  account: string | undefined,
  where: At,
  schema: Schema.Codec<A, unknown>,
  pages = 10
) =>
  Effect.gen(function* allPages() {
    const items: A[] = [];
    let page: number | null = 1;
    for (let read = 0; read < pages && page !== null; read += 1) {
      const found: { items: readonly A[]; next_page: number | null } =
        yield* getPage(account, where, schema, { page, per_page: 100 });
      items.push(...found.items);
      page = found.next_page;
    }
    return { items, more: page !== null };
  });

/** One write as the account, decoded with the schema. Fields left undefined are not sent. */
export const write = <A>(
  account: string | undefined,
  method: "POST" | "PUT",
  where: At,
  schema: Schema.Codec<A, unknown>,
  body?: Readonly<Record<string, unknown>>
) =>
  service
    .send({
      account,
      body:
        body === undefined
          ? undefined
          : Object.fromEntries(
              Object.entries(body).filter(([, value]) => value !== undefined)
            ),
      method,
      ...where,
    })
    .pipe(service.as(schema));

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

const strict = new TextDecoder("utf-8", { fatal: true });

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

const decoded = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};
// check-public: allow-next-line a placeholder base, never fetched
const pathname = (path: string) =>
  new URL(path, "https://gitlab.example.com").pathname;
const parts = (path: string) => path.split("/").filter((part) => part !== "");

/** A path's segments as connect matches them: split, then each decoded. */
const asConnectReads = (path: string) => parts(pathname(path)).map(decoded);

/** One segment as GitLab may read it: whole, or, holding an encoded /, as its pieces. */
interface Piece {
  readonly text: string;
  readonly whole: boolean;
}

/** Every reading of a path GitLab may make: each segment whole or split at /, .json dropped. */
const readings = (read: readonly string[]): Piece[][] => {
  let all: Piece[][] = [[]];
  for (const segment of read) {
    const options: Piece[][] = [[{ text: segment, whole: true }]];
    if (segment.includes("/")) {
      options.push(
        segment
          .split("/")
          .filter((part) => part !== "")
          .map((text) => ({ text, whole: false }))
      );
    }
    all = all.flatMap((before) =>
      options.map((option) => [...before, ...option])
    );
  }
  return all.flatMap((reading) => {
    const last = reading.at(-1);
    return last !== undefined && /\.json$/iu.test(last.text)
      ? [
          reading,
          [...reading.slice(0, -1), { ...last, text: last.text.slice(0, -5) }],
        ]
      : [reading];
  });
};

/**
 * Whether a pattern names a reading. A * is an id, which GitLab reads as one whole segment even
 * when it holds an encoded / (group%2Fproject); a fixed part may match a piece.
 */
const namesReading = (wanted: readonly string[], reading: readonly Piece[]) =>
  reading.length >= wanted.length &&
  wanted.every((part, at) => {
    const piece = reading[at];
    return part === "*" ? piece?.whole === true : part === piece?.text;
  });

/**
 * Whether a path reaches an endpoint whose credentials connect withholds, but is spelled so that
 * connect would not see it (an encoded / in a fixed part, a .json suffix): such a request is
 * refused before it is sent.
 */
export const slipsPastWithhold = (path: string): boolean => {
  const read = asConnectReads(path);
  return WITHHELD.some((entry) => {
    if (typeof entry === "string") {
      return false;
    }
    const wanted = parts(entry.path);
    const plain = read.map((text) => ({ text, whole: true }));
    return (
      !namesReading(wanted, plain) &&
      readings(read).some((reading) => namesReading(wanted, reading))
    );
  });
};

/**
 * Field names a request may not carry anywhere: a token, secret, password or key under any name
 * GitLab gives one (a webhook's token, a runner's registration token, an integration's api_key),
 * and the fields whose values are credentials as a whole (a webhook's url_variables and custom
 * headers, a chat integration's webhook address).
 */
const SENT_ANYWHERE =
  /(?:^|_)(?:token|secret|password|passphrase|credentials?)$|(?:api|private|signing|access|secret|client)_?key$|^(?:url_variables|custom_headers|webhook)$/iu;

/** A URL with a user or password in it, as a mirror's or an import's address may be. */
const CARRIES_LOGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/?#@\s]*@/iu;

/** The names of the credential fields connect withholds from the answers of this path. */
const withheldAt = (path: string): string[] => {
  const read = asConnectReads(path);
  return WITHHELD.flatMap((entry) => {
    if (typeof entry === "string") {
      return [entry];
    }
    const wanted = parts(entry.path);
    const named = readings(read).some((reading) =>
      namesReading(wanted, reading)
    );
    return named ? [...entry.fields] : [];
  });
};

/** Every key of a JSON value with what it holds, at any depth. */
const entriesOf = (value: unknown): [string, unknown][] => {
  if (Array.isArray(value)) {
    return value.flatMap(entriesOf);
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, inner]): [string, unknown][] => [
    [key, inner],
    ...entriesOf(inner),
  ]);
};

/**
 * The credentials a REST request would carry to GitLab, in its body or its query: a field connect
 * withholds from this endpoint's answers (a CI/CD variable's value), a field named for a
 * credential anywhere, and an address with a login in it (a mirror's or an import's URL). A secret
 * never passes through a function, so such a request is refused; sending one waits on connect
 * filling a field from a secret:// name.
 */
export const credentialsSent = (
  path: string,
  body: unknown,
  query: Readonly<Record<string, string>> | undefined
): string[] => {
  const here = new Set(withheldAt(path));
  const sent = [...entriesOf(body), ...Object.entries(query ?? {})].map(
    // A query key such as variables[][value] names the field it fills.
    ([key, value]): [string, unknown] => [
      key.replaceAll(/^.*\[|\]$/gu, ""),
      value,
    ]
  );
  return [
    ...new Set(
      sent.flatMap(([key, value]) => {
        if (here.has(key) || SENT_ANYWHERE.test(key)) {
          return [key];
        }
        return typeof value === "string" && CARRIES_LOGIN.test(value)
          ? [`${key} (an address with a login)`]
          : [];
      })
    ),
  ];
};
