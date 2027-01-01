// A stand-in for Confluence Cloud's REST API under api.atlassian.com, from Atlassian's published
// shapes: v2 spaces, pages and blog posts (with version numbers that must go up by one), footer
// and inline comments, and labels; v1 in fake-v1.ts. Kept in memory. Tests use it through a
// stand-in for connect; stand-in.ts serves it over HTTP for a proof on an engine.
import type { Answer, Request } from "atlassian/stand-in";
import { Schema } from "effect";

import { unlisted } from "./documented.ts";
import { decode, ok, refused } from "./fake-answers.ts";
import type { Kind, Route, StoredContent } from "./fake-answers.ts";
import { v1Routes } from "./fake-v1.ts";

interface StoredComment {
  readonly id: string;
  readonly pageId: string;
  readonly body: string;
}
/** A reply as Confluence has it under the comment it answers. */
export interface StoredReply {
  readonly at: string;
  readonly body: string;
  readonly id: string;
}
interface StoredInline {
  readonly id: string;
  readonly pageId: string;
  readonly body: string;
  readonly selection: string;
  resolution: "open" | "reopened" | "resolved";
  version: number;
}

const AUTHOR = "u-1";
const AT = "2026-12-08T10:00:00.000Z";
const SPACES = [
  { id: "65537", key: "ENG", name: "Engineering", type: "global" },
  { id: "65538", key: "DOCS", name: "Documentation", type: "global" },
];

const Body = Schema.Struct({
  representation: Schema.Literal("storage"),
  value: Schema.String,
});
const CreateContent = Schema.Struct({
  body: Schema.optionalKey(Body),
  parentId: Schema.optionalKey(Schema.String),
  spaceId: Schema.String,
  status: Schema.optionalKey(Schema.String),
  title: Schema.String,
});
const UpdateContent = Schema.Struct({
  body: Body,
  id: Schema.String,
  status: Schema.String,
  title: Schema.String,
  version: Schema.Struct({
    message: Schema.optionalKey(Schema.String),
    number: Schema.Finite,
  }),
});
const CreateComment = Schema.Struct({ body: Body, pageId: Schema.String });
const CreateInline = Schema.Struct({
  body: Body,
  inlineCommentProperties: Schema.Struct({
    textSelection: Schema.String,
    textSelectionMatchCount: Schema.Int,
    textSelectionMatchIndex: Schema.Int,
  }),
  pageId: Schema.String,
});
const UpdateInline = Schema.Struct({
  body: Body,
  resolved: Schema.optionalKey(Schema.Boolean),
  version: Schema.Struct({ number: Schema.Finite }),
});

export interface FakeConfluence {
  readonly answer: (request: Request) => Answer;
  /** Pages and blog posts, by id. */
  readonly pages: Map<string, StoredContent>;
  /** The replies to a comment or to a reply, by its id. */
  readonly replies: Map<string, readonly StoredReply[]>;
}

// A list page of `items` from `cursor`, with Confluence's next link.
const paged = <A>(
  items: readonly A[],
  path: string,
  query: Readonly<Record<string, string>> | undefined
) => {
  const start = Number(query?.cursor ?? "0");
  const size = Number(query?.limit ?? "25");
  const more = start + size < items.length;
  return {
    _links: {
      base: "https://example.atlassian.net/wiki",
      ...(more
        ? { next: `/wiki/api/v2${path}?cursor=${start + size}&limit=${size}` }
        : {}),
    },
    results: items.slice(start, start + size),
  };
};

const storage = (value: string) => ({
  storage: { representation: "storage", value },
});

const view = (content: StoredContent, withBody: boolean) => ({
  _links: {
    webui:
      content.kind === "pages"
        ? `/spaces/ENG/pages/${content.id}`
        : `/spaces/ENG/blog/${content.id}`,
  },
  ...(withBody ? { body: storage(content.body) } : {}),
  id: content.id,
  ...(content.kind === "pages" ? { parentId: content.parentId } : {}),
  spaceId: content.spaceId,
  status: content.status,
  title: content.title,
  version: { authorId: AUTHOR, createdAt: AT, number: content.version },
});
/**
 * The fake, receiving the headers connect sends with every request of the service (its
 * `api.headers`): Confluence refuses an upload without `X-Atlassian-Token: no-check`.
 */
export const fakeConfluence = (
  headers: Readonly<Record<string, string>> = {}
): FakeConfluence => {
  const pages = new Map<string, StoredContent>();
  const comments: StoredComment[] = [];
  const inline = new Map<string, StoredInline>();
  const replies = new Map<string, readonly StoredReply[]>();
  let next = 1000;
  const nextId = () => {
    next += 1;
    return String(next);
  };
  const add = (
    content: Omit<
      StoredContent,
      "id" | "status" | "version" | "labels" | "attachments"
    >,
    status: StoredContent["status"] = "current"
  ) => {
    const stored: StoredContent = {
      ...content,
      attachments: [],
      id: nextId(),
      labels: [],
      status,
      version: 1,
    };
    pages.set(stored.id, stored);
    return stored;
  };
  add({
    body: "<h1>Plan</h1><p>Ship &amp; tell.</p><ul><li>One</li><li>Two</li></ul>",
    kind: "pages",
    parentId: null,
    spaceId: "65537",
    title: "Release plan",
  });

  const live = (kind: Kind) =>
    [...pages.values()].filter(
      (content) => content.kind === kind && content.status === "current"
    );
  const found = (kind: Kind, id: string) => {
    const content = pages.get(id);
    return content?.kind === kind && content.status === "current"
      ? content
      : undefined;
  };
  /** One as it is asked for: what is out, or else by the state it is in. */
  const inState = (
    kind: Kind,
    id: string,
    query: Readonly<Record<string, string>> | undefined
  ) => {
    const content = pages.get(id);
    const asked =
      query?.["get-draft"] === "true" ? "draft" : (query?.status ?? "current");
    return content?.kind === kind && content.status === asked
      ? content
      : undefined;
  };
  const inlineView = (comment: StoredInline) => ({
    body: storage(comment.body),
    id: comment.id,
    pageId: comment.pageId,
    properties: { inlineOriginalSelection: comment.selection },
    resolutionStatus: comment.resolution,
    version: { authorId: AUTHOR, createdAt: AT, number: comment.version },
  });

  /** List, create, read, update and trash for pages or blog posts, which v2 keeps alike. */
  const contentRoutes = (kind: Kind): Route[] => [
    [
      "GET",
      new RegExp(`^/${kind}$`, "u"),
      ({ query }) =>
        ok(
          paged(
            live(kind)
              .filter(
                (content) =>
                  (query?.["space-id"] === undefined ||
                    content.spaceId === query["space-id"]) &&
                  (query?.title === undefined || content.title === query.title)
              )
              .map((content) => view(content, false)),
            `/${kind}`,
            query
          )
        ),
    ],
    [
      "POST",
      new RegExp(`^/${kind}$`, "u"),
      ({ body }) => {
        const ask = decode(CreateContent, body);
        if (
          ask === undefined ||
          !SPACES.some((space) => space.id === ask.spaceId)
        ) {
          return refused(400, "Invalid: a space id and a title are required.");
        }
        if (
          live(kind).some(
            (each) => each.spaceId === ask.spaceId && each.title === ask.title
          )
        ) {
          return refused(400, "One with this title already exists here.");
        }
        const content = add(
          {
            body: ask.body?.value ?? "",
            kind,
            parentId: ask.parentId ?? null,
            spaceId: ask.spaceId,
            title: ask.title,
          },
          ask.status === "draft" ? "draft" : "current"
        );
        return ok(view(content, true));
      },
    ],
    [
      "GET",
      new RegExp(`^/${kind}/(?<id>\\d+)$`, "u"),
      ({ query }, id) => {
        const content = inState(kind, id, query);
        return content === undefined
          ? refused(404, "Not found.")
          : ok(view(content, query?.["body-format"] === "storage"));
      },
    ],
    [
      "PUT",
      new RegExp(`^/${kind}/(?<id>\\d+)$`, "u"),
      ({ body }, id) => {
        const content = pages.get(id);
        const ask = decode(UpdateContent, body);
        if (content?.kind !== kind) {
          return refused(404, "Not found.");
        }
        if (ask === undefined || ask.id !== id) {
          return refused(400, "Invalid update.");
        }
        const wanted = content.status === "draft" ? 1 : content.version + 1;
        if (ask.version.number !== wanted) {
          return refused(409, "Version must be incremented on update.");
        }
        const isBack = content.status === "trashed";
        Object.assign(content, {
          // Atlassian brings back what is in the trash with its old text, whatever is sent.
          body: isBack ? content.body : ask.body.value,
          status: ask.status === "draft" ? "draft" : "current",
          title: ask.title,
          version: ask.version.number,
        });
        return ok(view(content, true));
      },
    ],
    [
      "DELETE",
      new RegExp(`^/${kind}/(?<id>\\d+)$`, "u"),
      (_, id) => {
        const content = found(kind, id);
        if (content === undefined) {
          return refused(404, "Not found.");
        }
        content.status = "trashed";
        return { body: null, status: 204 };
      },
    ],
    [
      "GET",
      new RegExp(`^/${kind}/(?<id>\\d+)/labels$`, "u"),
      ({ query }, id) =>
        ok(
          paged(
            (found(kind, id)?.labels ?? []).map((name) => ({
              id: `label-${name}`,
              name,
              prefix: "global",
            })),
            `/${kind}/${id}/labels`,
            query
          )
        ),
    ],
  ];

  const routes: Route[] = [
    [
      "GET",
      /^\/attachments\/(?<id>att\d+)$/u,
      ({ query }, id) => {
        const page = [...pages.values()].find((each) =>
          each.attachments.some((attachment) => attachment.id === id)
        );
        const attachment = page?.attachments.find((each) => each.id === id);
        const version =
          attachment?.versions[
            Number(query?.version ?? attachment.versions.length) - 1
          ];
        return page === undefined || version === undefined
          ? refused(404, "Attachment not found.")
          : ok({
              id,
              mediaType: version.mediaType,
              [page.kind === "pages" ? "pageId" : "blogPostId"]: page.id,
              title: version.title,
            });
      },
    ],
    [
      "GET",
      /^\/spaces$/u,
      ({ query }) => {
        const keys = query?.keys?.split(",");
        const ids = query?.ids?.split(",");
        const spaces = SPACES.filter(
          (space) =>
            (keys === undefined || keys.includes(space.key)) &&
            (ids === undefined || ids.includes(space.id))
        ).map((space) => ({
          ...space,
          _links: { webui: `/spaces/${space.key}` },
        }));
        return ok(paged(spaces, "/spaces", query));
      },
    ],
    [
      "GET",
      /^\/spaces\/(?<id>\d+)$/u,
      (_, id) => {
        const space = SPACES.find((each) => each.id === id);
        return space === undefined ? refused(404, "Not found.") : ok(space);
      },
    ],
    [
      "POST",
      /^\/content\/convert-ids-to-types$/u,
      () =>
        ok({
          results: Object.fromEntries(
            [...pages.values()].map(({ id, kind }) => [
              id,
              kind === "pages" ? "page" : "blogpost",
            ])
          ),
        }),
    ],
    [
      "GET",
      /^\/pages\/(?<id>\d+)\/direct-children$/u,
      ({ query }, id) =>
        ok(
          paged(
            live("pages").filter(({ parentId }) => parentId === id),
            `/pages/${id}/direct-children`,
            query
          )
        ),
    ],
    ...contentRoutes("pages"),
    ...contentRoutes("blogposts"),
    [
      "GET",
      /^\/pages\/(?<id>\d+)\/footer-comments$/u,
      ({ query }, id) =>
        ok(
          paged(
            comments
              .filter((comment) => comment.pageId === id)
              .map((comment) => ({
                body: storage(comment.body),
                id: comment.id,
                version: { authorId: AUTHOR, createdAt: AT, number: 1 },
              })),
            `/pages/${id}/footer-comments`,
            query
          )
        ),
    ],
    ...(["footer-comments", "inline-comments"] as const).map((kind): Route => [
      "GET",
      new RegExp(`^/${kind}/(?<id>\\d+)/children$`, "u"),
      ({ query }, id) =>
        ok(
          paged(
            (replies.get(id) ?? []).map((reply) => ({
              body: storage(reply.body),
              id: reply.id,
              parentCommentId: id,
              version: { authorId: AUTHOR, createdAt: reply.at, number: 1 },
            })),
            `/${kind}/${id}/children`,
            query
          )
        ),
    ]),
    [
      "POST",
      /^\/footer-comments$/u,
      ({ body }) => {
        const ask = decode(CreateComment, body);
        if (ask === undefined || !pages.has(ask.pageId)) {
          return refused(400, "Invalid comment.");
        }
        const comment = {
          body: ask.body.value,
          id: nextId(),
          pageId: ask.pageId,
        };
        comments.push(comment);
        return ok({
          body: storage(comment.body),
          id: comment.id,
          pageId: comment.pageId,
          version: { authorId: AUTHOR, createdAt: AT, number: 1 },
        });
      },
    ],
    [
      "GET",
      /^\/pages\/(?<id>\d+)\/inline-comments$/u,
      ({ query }, id) => {
        const wanted = query?.["resolution-status"]?.split(",");
        return ok(
          paged(
            [...inline.values()]
              .filter(
                (comment) =>
                  comment.pageId === id &&
                  (wanted === undefined || wanted.includes(comment.resolution))
              )
              .map(inlineView),
            `/pages/${id}/inline-comments`,
            query
          )
        );
      },
    ],
    [
      "POST",
      /^\/inline-comments$/u,
      ({ body }) => {
        const ask = decode(CreateInline, body);
        const page = ask === undefined ? undefined : pages.get(ask.pageId);
        const where = ask?.inlineCommentProperties;
        if (
          ask === undefined ||
          page === undefined ||
          where === undefined ||
          where.textSelectionMatchIndex >= where.textSelectionMatchCount ||
          !page.body.includes(where.textSelection)
        ) {
          return refused(400, "Invalid inline comment.");
        }
        const comment: StoredInline = {
          body: ask.body.value,
          id: nextId(),
          pageId: ask.pageId,
          resolution: "open",
          selection: where.textSelection,
          version: 1,
        };
        inline.set(comment.id, comment);
        return ok(inlineView(comment));
      },
    ],
    [
      "GET",
      /^\/inline-comments\/(?<id>\d+)$/u,
      (_, id) => {
        const comment = inline.get(id);
        return comment === undefined
          ? refused(404, "Comment not found.")
          : ok(inlineView(comment));
      },
    ],
    [
      "PUT",
      /^\/inline-comments\/(?<id>\d+)$/u,
      ({ body }, id) => {
        const comment = inline.get(id);
        const ask = decode(UpdateInline, body);
        if (comment === undefined) {
          return refused(404, "Comment not found.");
        }
        if (ask === undefined || ask.version.number !== comment.version + 1) {
          return refused(409, "Version must be incremented on update.");
        }
        comment.version = ask.version.number;
        if (ask.resolved !== undefined) {
          comment.resolution = ask.resolved ? "resolved" : "reopened";
        }
        return ok(inlineView(comment));
      },
    ],
  ];

  const v1 = v1Routes({
    headers,
    live: () => live("pages"),
    nextId,
    pages,
  });

  const answer = (request: Request): Answer => {
    if (request.path === "/oauth/token/accessible-resources") {
      return ok([
        {
          avatarUrl: "",
          id: "cloud-1",
          name: "example",
          scopes: ["search:confluence", "read:page:confluence"],
          url: "https://example.atlassian.net",
        },
      ]);
    }
    const at = /^\/ex\/confluence\/cloud-1\/wiki(?<rest>\/.*)$/u.exec(
      request.path
    )?.groups?.rest;
    const wrong = unlisted({ ...request, path: at ?? "" });
    if (wrong !== undefined) {
      return refused(
        400,
        `Provided value for '${wrong}' is not one of its own.`
      );
    }
    const [table, rest] =
      at?.startsWith("/api/v2") === true
        ? [routes, at.slice("/api/v2".length)]
        : [
            v1,
            at?.startsWith("/rest/api") === true
              ? at.slice("/rest/api".length)
              : undefined,
          ];
    for (const [method, pattern, route] of table) {
      const match = rest === undefined ? null : pattern.exec(rest);
      if (method === request.method && match !== null) {
        return route(request, match.groups?.id ?? "");
      }
    }
    return refused(404, `No route for ${request.method} ${request.path}`);
  };

  return { answer, pages, replies };
};
