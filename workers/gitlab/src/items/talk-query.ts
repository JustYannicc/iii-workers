/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The conversation of an item, the newest part first: GitLab's REST lists begin with the oldest and do not
// say which page is the last, while GraphQL gives the last ones, and those before them.
// https://docs.gitlab.com/api/graphql/reference/objects/#mergerequest (discussions)
import { UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";

import { maybe } from "../contracts.ts";
import type { Kind } from "../contracts/items-format.ts";
import { ifReadable, UtcTime } from "../service-time.ts";
import type { Address } from "./address.ts";
import { deskOf } from "./desk.ts";
import { graph } from "./graph.ts";
import type { Part } from "./graph.ts";
import type { Who } from "./problems.ts";
import { MrNode, PERSON } from "./rows.ts";

/** Threads and comments in one part, and answers read of each; less where GitLab finds that too costly. */
const SIZES = [
  { notes: 50, talk: 40 },
  { notes: 20, talk: 20 },
  { notes: 10, talk: 5 },
] as const;

const Note = Schema.Struct({
  author: MrNode.fields.author,
  body: Schema.String,
  createdAt: UtcTime,
  id: Schema.String,
  internal: ifReadable(Schema.NullOr(Schema.Boolean)),
  position: ifReadable(
    Schema.NullOr(
      Schema.Struct({
        diffRefs: maybe(Schema.Struct({ headSha: maybe(Schema.String) })),
        filePath: Schema.String,
        newLine: maybe(Schema.Int),
        newPath: maybe(Schema.String),
        oldLine: maybe(Schema.Int),
        oldPath: maybe(Schema.String),
      })
    )
  ),
  system: Schema.Boolean,
});
export type Note = typeof Note.Type;
const Discussion = Schema.Struct({
  id: Schema.String,
  notes: Schema.Struct({
    count: maybe(Schema.Int),
    nodes: maybe(Schema.Array(Schema.NullOr(Note))),
    pageInfo: maybe(Schema.Struct({ hasNextPage: Schema.Boolean })),
  }),
  resolvable: maybe(Schema.Boolean),
  resolved: maybe(Schema.Boolean),
  userPermissions: ifReadable(
    Schema.NullOr(
      Schema.Struct({ resolveNote: ifReadable(Schema.NullOr(Schema.Boolean)) })
    )
  ),
});
export type Discussion = typeof Discussion.Type;
const Talk = Schema.Struct({
  discussions: Schema.Struct({
    nodes: maybe(Schema.Array(Schema.NullOr(Discussion))),
    pageInfo: Schema.Struct({
      endCursor: maybe(Schema.String),
      hasNextPage: maybe(Schema.Boolean),
      hasPreviousPage: maybe(Schema.Boolean),
      startCursor: maybe(Schema.String),
    }),
  }),
});

const INTERNAL: Part = { text: "internal", uses: ["internal"] };
/** The same by its first name, on a GitLab from before the other. */
const CONFIDENTIAL: Part = {
  text: "internal: confidential",
  uses: ["confidential"],
};
const COUNT: Part = { text: "count", uses: ["count"] };
const RESOLVES: Part = {
  text: "userPermissions { resolveNote }",
  uses: ["userPermissions", "resolveNote"],
};
const FIELDS = {
  issue: "issue(iid: $iid)",
  pull_request: "mergeRequest(iid: $iid)",
} as const satisfies Record<Kind, string>;

/** Which part: the last ones, those before a cursor, or from the first on. */
export type Which =
  | { readonly before?: string | undefined }
  | { readonly after: string | undefined };

/** A part of a conversation. */
export interface Said {
  /** GitLab failed on some of it. */
  readonly isPartial: boolean;
  readonly nodes: readonly Discussion[];
  readonly page: (typeof Talk.Type)["discussions"]["pageInfo"];
}

const askTalk = (
  who: Who,
  { iid, kind, scope }: Address,
  which: Which,
  { notes, talk }: (typeof SIZES)[number]
) => {
  const isOnwards = "after" in which;
  // An issue's notes have no place in a diff.
  const place =
    kind === "issue"
      ? ""
      : "position { filePath newPath oldPath newLine oldLine diffRefs { headSha } }";
  return graph(
    who,
    (part) => {
      const internal = part(INTERNAL) || part(CONFIDENTIAL);
      return `query($path: ID!, $iid: String!, $count: Int, $from: String) { project(fullPath: $path) { item: ${FIELDS[kind]} {
      discussions(${isOnwards ? "first: $count, after: $from" : "last: $count, before: $from"}) {
        pageInfo { hasNextPage endCursor hasPreviousPage startCursor }
        nodes { id resolvable resolved ${part(RESOLVES)} notes(first: ${notes}) {
          ${part(COUNT)} pageInfo { hasNextPage }
          nodes { id body system createdAt author { ${PERSON} } ${internal} ${place} }
        } }
      }
    } } }`;
    },
    {
      count: talk,
      from: (isOnwards ? which.after : which.before) ?? null,
      iid: String(iid),
      path: scope,
    },
    Schema.Struct({
      project: maybe(Schema.Struct({ item: maybe(Talk) })),
    })
  ).pipe(
    Effect.flatMap(({ data, errors }) => {
      const found = data.project?.item?.discussions;
      const all = found?.nodes;
      // Without it there is no telling whether anybody said anything.
      if (found === undefined || all === undefined || all === null) {
        return Effect.fail(noTalk);
      }
      const nodes = all.filter((one) => one !== null);
      return Effect.succeed<Said>({
        isPartial: errors.length > 0,
        nodes,
        page: found.pageInfo,
      });
    })
  );
};

const noTalk = new UnexpectedAnswer({
  reason: "GitLab gave no conversation of the item",
  service: "GitLab",
});

/** What GitLab once found too costly it is not asked again. */
export const talkOf = (who: Who, address: Address, which: Which) =>
  Effect.gen(function* askSmaller() {
    const { lighter } = yield* deskOf;
    const key = `${who.source} talk ${address.kind}`;
    const [large, middle, small] = SIZES;
    const known = lighter.get(key) ?? 0;
    const ask = (size: (typeof SIZES)[number], weight: number) =>
      askTalk(who, address, which, size).pipe(
        Effect.tap(() => Effect.sync(() => lighter.set(key, weight)))
      );
    const least = ask(small, 2);
    const less =
      known > 1
        ? least
        : ask(middle, 1).pipe(Effect.catchTag("TooMuch", () => least));
    return yield* known > 0
      ? less
      : ask(large, 0).pipe(Effect.catchTag("TooMuch", () => less));
  });
