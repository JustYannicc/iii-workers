// What every change others may see goes through once the person approved it: that the id still
// names what they read, and the words they read. An id says nothing to a person, so each such
// call carries the name, and nothing is changed when Todoist calls it otherwise.
import { SignInRequired } from "connect/service";
import { Effect, Schema } from "effect";

import { NotWhatWasApproved } from "./fields.ts";
import { todoist } from "./service.ts";
import { page } from "./shapes.ts";

const Named = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  parent_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** Which of an account's things a call names, and the name the person read. */
interface Approved {
  readonly account?: string | undefined;
  readonly id: string;
  readonly name: string;
}

type What = NotWhatWasApproved["what"];

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (
  what: What,
  id: string,
  holds: boolean,
  reason: NotWhatWasApproved["reason"] = "reads_otherwise"
) =>
  holds
    ? Effect.void
    : Effect.fail(new NotWhatWasApproved({ id, reason, what }));

/**
 * Fails before asking Todoist when the account's sign-in lacks a right that connect asks for
 * beside those every account has (more_scopes): only signing in again gives it.
 */
export const requireScope = Effect.fnUntraced(function* requireScope(
  named: string | undefined,
  scope: "project:delete"
) {
  const { account, scopes, sign_in_url } = yield* todoist.find(named);
  if (!scopes.includes(scope)) {
    yield* new SignInRequired({
      account,
      reason: `the sign-in did not grant ${scope}, which this needs; signing in again asks for it.`,
      service: todoist.id,
      sign_in_url,
    });
  }
});

export const isProject = ({ account, id, name }: Approved) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { project: id },
      path: "/api/v1/projects/{project}",
    })
    .pipe(
      todoist.as(Named),
      Effect.flatMap((found) => heldTo("project", id, found.name === name))
    );

export const isSection = ({ account, id, name }: Approved) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { section: id },
      path: "/api/v1/sections/{section}",
    })
    .pipe(
      todoist.as(Named),
      Effect.flatMap((found) => heldTo("section", id, found.name === name))
    );

export const isLabel = ({ account, id, name }: Approved) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { label: id },
      path: "/api/v1/labels/{label}",
    })
    .pipe(
      todoist.as(Named),
      Effect.flatMap((found) => heldTo("label", id, found.name === name))
    );

/** Most a page of a list holds at Todoist. */
export const PAGE = 200;

/** One page of a list. */
interface Listed<T> {
  readonly next_cursor: string | null;
  readonly results: readonly T[];
}

/** Everything a list holds, page after page. */
export const all = Effect.fnUntraced(function* all<T, E, R>(
  read: (cursor: string | undefined) => Effect.Effect<Listed<T>, E, R>
) {
  const found: T[] = [];
  let cursor: string | undefined;
  do {
    const { next_cursor, results }: Listed<T> = yield* read(cursor);
    found.push(...results);
    cursor = next_cursor ?? undefined;
  } while (cursor !== undefined);
  return found;
});

/** The account's projects: those in use, or the archived ones. */
const projectsAt = (
  account: string | undefined,
  path: "/api/v1/projects" | "/api/v1/projects/archived"
) =>
  all((cursor) =>
    todoist
      .send({ account, method: "GET", path, query: { cursor, limit: PAGE } })
      .pipe(todoist.as(page(Named)))
  );

/** Everything below `id`, however deep. */
export const below = <
  T extends { readonly id: string; readonly parent_id?: string | null },
>(
  id: string,
  things: readonly T[]
): readonly T[] =>
  things
    .filter(({ parent_id }) => parent_id === id)
    .flatMap((child) => [child, ...below(child.id, things)]);

/** The projects in use below one. */
export const projectsBelow = (account: string | undefined, id: string) =>
  projectsAt(account, "/api/v1/projects").pipe(
    Effect.map((projects) => below(id, projects))
  );

const sorted = (names: readonly string[]) => JSON.stringify(names.toSorted());

/**
 * Archiving or deleting a project takes every project below it along: the call names them all, or
 * nothing is changed. A deletion takes archived ones too.
 */
export const hasSubProjects = Effect.fnUntraced(
  function* hasSubProjects(project: {
    readonly account?: string | undefined;
    readonly archivedToo: boolean;
    readonly id: string;
    readonly names: readonly string[];
  }) {
    const { account, archivedToo, id, names } = project;
    const projects = yield* projectsAt(account, "/api/v1/projects");
    const archived = archivedToo
      ? yield* projectsAt(account, "/api/v1/projects/archived")
      : [];
    const found = below(id, [...projects, ...archived]);
    if (sorted(found.map(({ name }) => name)) !== sorted(names)) {
      yield* new NotWhatWasApproved({
        id,
        reason: "sub_projects_differ",
        what: "project",
      });
    }
  }
);

/** Words as they are: quoted, so a quote or a line break in them cannot be misread. */
export const quoted = (text: string) => JSON.stringify(text);

/** Which account a call acts for, as the person approving it reads it. */
export const asAccount = (account: string | undefined) =>
  account === undefined ? "the default account" : `account ${account}`;
