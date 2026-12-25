/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the handlers share: Confluence's v2 answers as far as they read them, and the helpers that
// turn a space key into its id, a body into storage format, and a page or blog post into what a
// function answers. Pages and blog posts are the same shape in v2, under /pages and /blogposts.
import { NotWhatWasApproved } from "atlassian";
import { Effect, Schema } from "effect";

import { InputRefused, SpaceNotFound } from "./contracts.ts";
import { service } from "./service.ts";
import type { siteOf, Where } from "./site.ts";
import { storageToText, textToStorage } from "./storage.ts";
import { holdsOf } from "./texts.ts";
import { wherever } from "./written.ts";

export type At = Effect.Success<ReturnType<typeof siteOf>>;

/** Where v2 keeps pages and where it keeps blog posts. */
export type Kind = "pages" | "blogposts";

const Links = Schema.optionalKey(
  Schema.Struct({
    next: Schema.optionalKey(Schema.String),
    webui: Schema.optionalKey(Schema.String),
  })
);
export const Storage = Schema.optionalKey(
  Schema.Struct({
    storage: Schema.optionalKey(Schema.Struct({ value: Schema.String })),
  })
);
export const listOf = <A>(item: Schema.Codec<A, unknown>) =>
  Schema.Struct({ _links: Links, results: Schema.Array(item) });

export const RawSpace = Schema.Struct({
  _links: Links,
  id: Schema.String,
  key: Schema.String,
  name: Schema.String,
  type: Schema.optionalKey(Schema.String),
});

const Version = Schema.optionalKey(
  Schema.Struct({
    authorId: Schema.optionalKey(Schema.String),
    createdAt: Schema.optionalKey(Schema.String),
    number: Schema.Int,
  })
);

/** A page or a blog post; a blog post has no parent. */
export const RawContent = Schema.Struct({
  _links: Links,
  body: Storage,
  id: Schema.String,
  parentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  spaceId: Schema.String,
  status: Schema.String,
  title: Schema.String,
  version: Version,
});
export type RawContent = typeof RawContent.Type;

/** What a list shows of a page or blog post. */
export const summaryOf = (at: At, content: RawContent) => ({
  id: content.id,
  space_id: content.spaceId,
  status: content.status,
  title: content.title,
  url: at.web(content._links?.webui),
  version: content.version?.number ?? null,
});

/** A page or blog post read on its own: its summary, last author, body both ways, and when. */
export const detailOf = (at: At, content: RawContent) => {
  const storage = content.body?.storage?.value ?? "";
  return {
    ...summaryOf(at, content),
    author_id: content.version?.authorId ?? null,
    holds: holdsOf(storage) ?? null,
    storage,
    text: storageToText(storage),
    updated: content.version?.createdAt ?? null,
  };
};

/** A space's numeric id, which v2 addresses take, from its key or id. */
export const spaceIdOf = (at: At, space: string) =>
  /^[0-9]+$/u.test(space)
    ? Effect.succeed(space)
    : at
        .send({
          method: "GET",
          path: `${at.v2}/spaces`,
          query: { keys: space },
        })
        .pipe(
          service.as(listOf(RawSpace)),
          Effect.flatMap(({ results }) =>
            results[0] === undefined
              ? Effect.fail(new SpaceNotFound({ space }))
              : Effect.succeed(results[0].id)
          )
        );

/**
 * The body a create or update sends: storage as given, else text made storage; undefined when
 * neither is given. Both at once is refused rather than one silently winning.
 */
export const bodyOf = (input: {
  readonly storage?: string;
  readonly text?: string;
}) =>
  input.storage !== undefined && input.text !== undefined
    ? Effect.fail(
        new InputRefused({
          reason: "Give the body as text or as storage, not both.",
        })
      )
    : Effect.succeed(
        input.storage ??
          (input.text === undefined ? undefined : textToStorage(input.text))
      );

/** The address of one page or blog post. */
export const contentPath = (at: At, kind: Kind, id: string): Where => ({
  params: { id, kind },
  path: `${at.v2}/{kind}/{id}`,
});

/** One page or blog post with its body in storage format, a draft or one in the trash too. */
export const readContent = (at: At, kind: Kind, id: string) =>
  wherever(kind, (state) =>
    at
      .send({
        method: "GET",
        ...contentPath(at, kind, id),
        query: { "body-format": "storage", ...state },
      })
      .pipe(service.as(RawContent))
  );

/**
 * Fails unless a page still is what the person approved. That was held to an earlier read, and this is
 * the last one before the change: a draft has no versions by which Confluence would refuse it.
 */
const stillAsApproved = (
  names: Schema.JsonObject | undefined,
  { body, status }: RawContent
) => {
  const now = { status, stored: body?.storage?.value };
  const other = (["status", "stored"] as const).find(
    (name) => names?.[name] !== undefined && names[name] !== now[name]
  );
  return other === undefined
    ? Effect.void
    : Effect.fail(
        new NotWhatWasApproved({
          reason: now[other] === undefined ? "unreadable" : "reads_otherwise",
          what: `names.${other}`,
        })
      );
};

/**
 * Replace a page's or blog post's title or body at its next version. Confluence replaces title and
 * body together, so what it is now is read first: for what the call does not give, and to hand back.
 */
export const updateContent = Effect.fn("confluence.updateContent")(
  function* updateContent(
    at: At,
    kind: Kind,
    input: {
      readonly id: string;
      readonly storage?: string;
      readonly text?: string;
      readonly title?: string;
      readonly version?: number;
      readonly message?: string;
      readonly names?: Schema.JsonObject | undefined;
    }
  ) {
    const body = yield* bodyOf(input);
    if (body === undefined && input.title === undefined) {
      return yield* new InputRefused({
        reason: "Give a new title, a body, or both; nothing would change.",
      });
    }
    const current = yield* readContent(at, kind, input.id);
    yield* stillAsApproved(input.names, current);
    const now = yield* at
      .send({
        body: {
          body: {
            representation: "storage",
            value: body ?? current.body?.storage?.value ?? "",
          },
          id: input.id,
          status: "current",
          title: input.title ?? current.title,
          version: {
            // A draft never published has no version yet, and Confluence takes only 1 for its first.
            number:
              current.status === "draft"
                ? 1
                : (input.version ?? current.version?.number ?? 0) + 1,
            ...(input.message === undefined ? {} : { message: input.message }),
          },
        },
        method: "PUT",
        ...contentPath(at, kind, input.id),
      })
      .pipe(service.as(RawContent));
    return {
      before: {
        title: current.title,
        version: current.version?.number ?? null,
      },
      now,
    };
  }
);
