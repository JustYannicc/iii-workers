import { Schema } from "effect";

import { ACTIONS_LOGIN, LABEL } from "./lander-queue.ts";

const CommentSchema = Schema.Struct({
  at: Schema.String,
  body: Schema.String,
  by: Schema.String,
  id: Schema.Int,
  updatedAt: Schema.String,
});

const ReadCheckSchema = Schema.Struct({
  completedAt: Schema.optional(Schema.String),
  conclusion: Schema.optional(Schema.String),
  context: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
});

const PullReadSchema = Schema.Struct({
  baseRefName: Schema.String,
  comments: Schema.Array(CommentSchema),
  commentsHavePrevious: Schema.Boolean,
  headRefOid: Schema.String,
  isDraft: Schema.Boolean,
  number: Schema.Int,
  /** The number of the GitHub stack it is in; absent outside one. */
  stack: Schema.optional(Schema.Int),
  state: Schema.String,
  statusCheckRollup: Schema.Array(ReadCheckSchema),
  statusChecksHaveNextPage: Schema.Boolean,
  updatedAt: Schema.String,
});

const GraphQLCommentSchema = Schema.Struct({
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  authorAssociation: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  databaseId: Schema.optional(Schema.NullOr(Schema.Int)),
  updatedAt: Schema.String,
});

const GraphQLCheckContextSchema = Schema.Struct({
  __typename: Schema.String,
  completedAt: Schema.optional(Schema.NullOr(Schema.String)),
  conclusion: Schema.optional(Schema.NullOr(Schema.String)),
  context: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
});

const GraphQLCommentsSchema = Schema.Struct({
  nodes: Schema.Array(GraphQLCommentSchema),
  pageInfo: Schema.Struct({ hasPreviousPage: Schema.Boolean }),
});

const GraphQLStatusCheckRollupSchema = Schema.Struct({
  contexts: Schema.Struct({
    nodes: Schema.Array(GraphQLCheckContextSchema),
    pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean }),
  }),
});

const GraphQLNodeSchema = Schema.Struct({
  __typename: Schema.String,
  baseRefName: Schema.optional(Schema.String),
  comments: Schema.optional(Schema.NullOr(GraphQLCommentsSchema)),
  headRefOid: Schema.optional(Schema.String),
  isDraft: Schema.optional(Schema.Boolean),
  number: Schema.optional(Schema.Int),
  stack: Schema.optional(Schema.NullOr(Schema.Struct({ number: Schema.Int }))),
  state: Schema.optional(Schema.String),
  statusCheckRollup: Schema.optional(
    Schema.NullOr(GraphQLStatusCheckRollupSchema)
  ),
  updatedAt: Schema.optional(Schema.String),
});

const GraphQLSearchResponseSchema = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      pullRequests: Schema.Struct({
        nodes: Schema.Array(GraphQLNodeSchema),
        pageInfo: Schema.Struct({
          endCursor: Schema.NullOr(Schema.String),
          hasNextPage: Schema.Boolean,
        }),
      }),
    }),
  }),
});

const decodePullRead = Schema.decodeUnknownSync(PullReadSchema);
const decodeReadCheck = Schema.decodeUnknownSync(ReadCheckSchema);
const decodeGraphQLPage = Schema.decodeUnknownSync(GraphQLSearchResponseSchema);

export type PullRead = typeof PullReadSchema.Type;
export type ReadCheck = typeof ReadCheckSchema.Type;

export interface PullReadPage {
  readonly endCursor: string | null;
  readonly hasNextPage: boolean;
  readonly pulls: readonly PullRead[];
}

const MAY_WRITE = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** The repository connection avoids Search's 1,000-result ceiling. */
export const pullReadQuery = (repository: string): string => {
  const [owner, name] = repository.split("/");
  if (owner === undefined || name === undefined) {
    throw new Error("repository must be owner/name");
  }

  return [
    "query($endCursor: String) {",
    `  repository(owner: "${owner}", name: "${name}") {`,
    "    pullRequests(",
    "      first: 100,",
    "      states: OPEN,",
    `      labels: ["${LABEL}"],`,
    "      orderBy: { field: UPDATED_AT, direction: DESC },",
    "      after: $endCursor",
    "    ) {",
    "      pageInfo { hasNextPage endCursor }",
    "      nodes {",
    "        __typename",
    "        ... on PullRequest {",
    "          number",
    "          updatedAt",
    "          state",
    "          baseRefName",
    "          headRefOid",
    "          isDraft",
    "          stack { number }",
    "          comments(last: 100, orderBy: { field: UPDATED_AT, direction: ASC }) {",
    "            pageInfo { hasPreviousPage }",
    "            nodes {",
    "              databaseId",
    "              body",
    "              createdAt",
    "              updatedAt",
    "              authorAssociation",
    "              author { login }",
    "            }",
    "          }",
    "          statusCheckRollup {",
    "            contexts(first: 100) {",
    "              pageInfo { hasNextPage }",
    "              nodes {",
    "                __typename",
    "                ... on CheckRun {",
    "                  name",
    "                  status",
    "                  conclusion",
    "                  startedAt",
    "                  completedAt",
    "                }",
    "                ... on StatusContext { context state }",
    "              }",
    "            }",
    "          }",
    "        }",
    "      }",
    "    }",
    "  }",
    "}",
  ].join("\n");
};

const readCheck = (
  context: typeof GraphQLCheckContextSchema.Type
): typeof ReadCheckSchema.Type =>
  decodeReadCheck(
    context.__typename === "CheckRun"
      ? {
          name: context.name,
          status: context.status,
          conclusion: context.conclusion ?? undefined,
          startedAt: context.startedAt ?? undefined,
          completedAt: context.completedAt ?? undefined,
        }
      : { context: context.context, state: context.state }
  );

const pullRead = (node: typeof GraphQLNodeSchema.Type): PullRead => {
  const fields = Schema.decodeUnknownSync(
    Schema.Struct({
      baseRefName: Schema.String,
      comments: Schema.optional(Schema.NullOr(GraphQLCommentsSchema)),
      headRefOid: Schema.String,
      isDraft: Schema.Boolean,
      number: Schema.Int,
      state: Schema.String,
      statusCheckRollup: Schema.optional(
        Schema.NullOr(GraphQLStatusCheckRollupSchema)
      ),
      updatedAt: Schema.String,
    })
  )({
    baseRefName: node.baseRefName,
    comments: node.comments,
    headRefOid: node.headRefOid,
    isDraft: node.isDraft,
    number: node.number,
    state: node.state,
    statusCheckRollup: node.statusCheckRollup,
    updatedAt: node.updatedAt,
  });

  const comments = (fields.comments?.nodes ?? [])
    .filter(
      (comment) =>
        (comment.body.startsWith("Queued to land at ") ||
          comment.body.startsWith("Not landed at ")) &&
        (MAY_WRITE.has(comment.authorAssociation) ||
          comment.author?.login === ACTIONS_LOGIN)
    )
    .map((comment) => ({
      at: comment.createdAt,
      body: comment.body,
      by: comment.author?.login ?? "",
      id: comment.databaseId,
      updatedAt: comment.updatedAt,
    }))
    .toSorted((left, right) => left.at.localeCompare(right.at));

  const statusCheckRollup = (
    fields.statusCheckRollup?.contexts.nodes ?? []
  ).map(readCheck);
  const statusChecksHaveNextPage =
    fields.statusCheckRollup?.contexts.pageInfo.hasNextPage ?? false;

  const read = {
    baseRefName: fields.baseRefName,
    comments,
    commentsHavePrevious: fields.comments?.pageInfo.hasPreviousPage ?? false,
    headRefOid: fields.headRefOid,
    isDraft: fields.isDraft,
    number: fields.number,
    state: fields.state,
    statusCheckRollup,
    statusChecksHaveNextPage,
    updatedAt: fields.updatedAt,
  };
  const stack = node.stack?.number;
  return decodePullRead(stack === undefined ? read : { ...read, stack });
};

/** Parse one raw GraphQL response page returned by gh api graphql. */
export const parsePullReadPage = (response: string): PullReadPage => {
  const page = decodeGraphQLPage(JSON.parse(response));
  const { pullRequests } = page.data.repository;
  return {
    endCursor: pullRequests.pageInfo.endCursor,
    hasNextPage: pullRequests.pageInfo.hasNextPage,
    pulls: pullRequests.nodes.flatMap((node) =>
      node.__typename === "PullRequest" ? [pullRead(node)] : []
    ),
  };
};
