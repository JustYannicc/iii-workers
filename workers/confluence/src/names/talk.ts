// What a call names of what is said and hung on a page: comments, tasks and files.
import { one, textAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { storageToText } from "../storage.ts";
import { has, idAt, known, maybe, oneOf, personName, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";
import { spaceById, thingById } from "./things.ts";

const Text = maybe(
  Schema.Struct({ storage: maybe(Schema.Struct({ value: text })) })
);
const wordsOf = (body: typeof Text.Type | undefined) => {
  const storage = known(body?.storage?.value);
  return storage === undefined ? undefined : storageToText(storage);
};

const Comment = Schema.Struct({
  attachmentId: text,
  blogPostId: text,
  body: Text,
  pageId: text,
  version: maybe(Schema.Struct({ authorId: text })),
});

/** Where Confluence keeps the two kinds of comments. */
export type Comments = "footer-comments" | "inline-comments";

const readComment = (at: Site, place: Comments, id: string) =>
  at
    .send({
      method: "GET",
      params: { id, place },
      path: `${at.v2}/{place}/{id}`,
      query: { "body-format": "storage" },
    })
    .pipe(service.as(Comment));

/** The text of the comment a call changes, as Confluence stores it. */
export const commentText =
  (place: Comments) =>
  (given: Given, at: Site): Effect.Effect<string | undefined, Fails, Needs> =>
    readComment(at, place, idAt(given, "comment-id")).pipe(
      Effect.map(({ body }) => known(body?.storage?.value))
    );

const Attachment = Schema.Struct({
  blogPostId: text,
  pageId: text,
  title: text,
});
/** A file. One in the trash is read the same way: when Confluence does not show it, nothing is done. */
const readAttachment = (at: Site, id: string) =>
  at
    .send({
      method: "GET",
      // A file's id begins with att at Confluence; some of its functions take the number alone.
      params: { id: id.startsWith("att") ? id : `att${id}` },
      path: `${at.v2}/attachments/{id}`,
    })
    .pipe(service.as(Attachment));

interface On {
  readonly attachmentId?: string | null | undefined;
  readonly blogPostId?: string | null | undefined;
  readonly pageId?: string | null | undefined;
}
/** What a name says of the page something is on: its title, or the space it is in. */
type Says = "space" | "title";

const pageSays = (
  at: Site,
  id: string,
  says: Says
): Effect.Effect<string | undefined, Fails, Needs> =>
  thingById(at, id).pipe(
    Effect.flatMap((thing) => {
      const space = known(thing?.spaceId);
      if (says === "title") {
        return Effect.succeed(known(thing?.title));
      }
      return space === undefined
        ? Effect.succeed(undefined)
        : spaceById(at, space).pipe(Effect.map(({ name }) => known(name)));
    })
  );

/**
 * The title of the page or blog post something is on, a file's name for a comment on a file; or the
 * space that is in, since two spaces can have a page of one title.
 */
const holder = (
  at: Site,
  on: On,
  says: Says
): Effect.Effect<string | undefined, Fails, Needs> => {
  const id = known(on.pageId) ?? known(on.blogPostId);
  if (id !== undefined) {
    return pageSays(at, id, says);
  }
  const file = known(on.attachmentId);
  return file === undefined
    ? Effect.succeed(undefined)
    : readAttachment(at, file).pipe(
        Effect.flatMap(({ blogPostId, pageId, title }) => {
          const page = known(pageId) ?? known(blogPostId);
          if (says === "title") {
            return Effect.succeed(known(title));
          }
          return page === undefined
            ? Effect.succeed(undefined)
            : pageSays(at, page, says);
        })
      );
};

const REPLIES_MOST = 100;

/** A comment a call names by id: what it is on, whose it is, what it says, how many answered. */
export const commentNames = (place: Comments, field = "comment-id") => {
  const read = (given: Given, at: Site) =>
    readComment(at, place, idAt(given, field));
  return {
    author: oneOf(
      "Who wrote the comment, or changed it last, by their name at Atlassian.",
      field,
      (at, _id, given) =>
        read(given, at).pipe(
          Effect.flatMap(({ version }) => {
            const id = known(version?.authorId);
            return id === undefined
              ? Effect.succeed(undefined)
              : personName(at, id);
          })
        ),
      []
    ),
    on: oneOf(
      "The title of the page or blog post the comment is on, or the name of the file.",
      field,
      (at, _id, given) =>
        read(given, at).pipe(
          Effect.flatMap((comment) => holder(at, comment, "title"))
        ),
      []
    ),
    replies: oneOf(
      `How many replies the comment has, or "more than ${REPLIES_MOST}".`,
      field,
      (at, id) =>
        at
          .send({
            method: "GET",
            params: { id, place },
            path: `${at.v2}/{place}/{id}/children`,
            query: { limit: REPLIES_MOST },
          })
          .pipe(
            service.as(
              Schema.Struct({
                _links: maybe(Schema.Struct({ next: text })),
                results: maybe(Schema.Array(Schema.Json)),
              })
            ),
            Effect.map(({ _links, results }) => {
              const found = results?.length;
              return found === undefined || known(_links?.next) === undefined
                ? found?.toString()
                : `more than ${found}`;
            })
          ),
      []
    ),
    space: oneOf(
      "The name of the space that is in.",
      field,
      (at, _id, given) =>
        read(given, at).pipe(
          Effect.flatMap((comment) => holder(at, comment, "space"))
        ),
      []
    ),
    text: oneOf(
      "What the comment says now, as plain text (as confluence::comments::list answers it).",
      field,
      (at, _id, given) =>
        read(given, at).pipe(Effect.map(({ body }) => wordsOf(body))),
      []
    ),
  };
};

const newOn = (
  says: Says,
  description: string,
  of: readonly string[] = []
): Reads =>
  one({
    description,
    of,
    read: (given, at) =>
      holder(
        at,
        {
          attachmentId: textAt(given, "body", "attachmentId"),
          blogPostId: textAt(given, "body", "blogPostId"),
          pageId: textAt(given, "body", "pageId"),
        },
        says
      ),
    when: (given) => !has("body.parentCommentId")(given),
  });

/** What a new comment goes on, when the call names that itself and not a comment to answer. */
export const commentedOn = (...fields: readonly string[]) => ({
  on: newOn(
    "title",
    "The title of the page or blog post it goes on, or the name of the file.",
    fields
  ),
  space: newOn("space", "The name of the space that is in."),
});

const Task = Schema.Struct({
  assignedTo: text,
  blogPostId: text,
  body: Text,
  pageId: text,
});
const readTask = (given: Given, at: Site) =>
  at
    .send({
      method: "GET",
      params: { id: idAt(given, "id") },
      path: `${at.v2}/tasks/{id}`,
      query: { "body-format": "storage" },
    })
    .pipe(service.as(Task));

/** A task: its words, the page it is on, and who has it: Confluence names nobody for one nobody has. */
export const taskNames = {
  assignee: one<Site, Fails, Needs>({
    description: 'Who has the task, by their name at Atlassian, or "nobody".',
    of: [],
    read: (given, at) =>
      readTask(given, at).pipe(
        Effect.flatMap(({ assignedTo }) =>
          known(assignedTo) === undefined
            ? Effect.succeed("nobody")
            : personName(at, assignedTo ?? "")
        )
      ),
  }),
  on: one<Site, Fails, Needs>({
    description: "The title of the page or blog post the task is on.",
    of: [],
    read: (given, at) =>
      readTask(given, at).pipe(
        Effect.flatMap((task) => holder(at, task, "title"))
      ),
  }),
  space: one<Site, Fails, Needs>({
    description: "The name of the space that is in.",
    of: [],
    read: (given, at) =>
      readTask(given, at).pipe(
        Effect.flatMap((task) => holder(at, task, "space"))
      ),
  }),
  task: one<Site, Fails, Needs>({
    description: "What the task says now, as plain text.",
    of: [],
    read: (given, at) =>
      readTask(given, at).pipe(Effect.map(({ body }) => wordsOf(body))),
  }),
};

/** A file by its id: what it is called now, and what it is on. */
export const fileNames = (field: string, of: readonly string[] = [field]) => {
  const read = (at: Site, given: Given) =>
    readAttachment(at, idAt(given, field));
  return {
    file: oneOf(
      "What the file is called now.",
      field,
      (at, _id, given) =>
        read(at, given).pipe(Effect.map(({ title }) => known(title))),
      of
    ),
    on: oneOf(
      "The title of the page or blog post the file is on.",
      field,
      (at, _id, given) =>
        read(at, given).pipe(
          Effect.flatMap((file) => holder(at, file, "title"))
        ),
      []
    ),
    space: oneOf(
      "The name of the space that is in.",
      field,
      (at, _id, given) =>
        read(at, given).pipe(
          Effect.flatMap((file) => holder(at, file, "space"))
        ),
      []
    ),
  };
};
