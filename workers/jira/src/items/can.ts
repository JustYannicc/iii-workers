import { Predicate } from "effect";
import type { Schema } from "effect";
// What this account can do with an issue now, by what Jira says it may and what the issue's screens have.
import type { Action } from "item-pages/format";

import { act, need } from "./actions.ts";
import type { Input } from "./actions.ts";
import { plainOf } from "./plain.ts";
import type { Readers } from "./readers.ts";
import { readersOf, whyUnsaid } from "./readers.ts";

/** Jira's names for what somebody may do: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-permissions/ */
export const PERMISSIONS = [
  "ADD_COMMENTS",
  "ASSIGN_ISSUES",
  "DELETE_ALL_COMMENTS",
  "DELETE_OWN_COMMENTS",
  "EDIT_ALL_COMMENTS",
  "EDIT_ISSUES",
  "EDIT_OWN_COMMENTS",
  "TRANSITION_ISSUES",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** An issue as far as what can be done with it goes by it. */
export interface Subject {
  readonly description: Schema.Json | undefined;
  /** The fields Jira lets this account change. */
  readonly editable: ReadonlySet<string>;
  readonly isAssigned: boolean;
  readonly isDone: boolean;
  readonly may: ReadonlySet<Permission>;
  readonly moves: NonNullable<Action["choices"]>;
  readonly readers: Readers;
  /** What every function of the issue is given. */
  readonly thing: Input;
  readonly title: string;
  /** When it last changed, as Jira writes it: a change is refused when that is another by then. */
  readonly updated: string;
}

const edits = (subject: Subject): readonly Action[] => {
  const { description, editable, isAssigned, may, thing, title, updated } =
    subject;
  if (!may.has("EDIT_ISSUES")) {
    return [];
  }
  const input: Input = {
    ...thing,
    names: { issue: title },
    unchanged_since: updated,
  };
  const plain = plainOf("description", description ?? null);
  return [
    ...(editable.has("summary")
      ? [
          act("edit", input, {
            needs: [need("summary", "Title", { value: title })],
          }),
        ]
      : []),
    ...(editable.has("description")
      ? [
          act("edit", input, {
            needs: [
              need("description", "Description", {
                required: false,
                ...("text" in plain && { value: plain.text }),
              }),
            ],
            why: "why" in plain ? plain.why : undefined,
          }),
        ]
      : []),
    ...(editable.has("labels")
      ? [
          act(
            "labels",
            { ...thing, names: { issue: title } },
            {
              needs: [
                need("add_labels", "Add", { of: "labels", required: false }),
                need("remove_labels", "Remove", {
                  of: "labels",
                  removes: true,
                  required: false,
                }),
              ],
            }
          ),
        ]
      : []),
    ...(editable.has("assignee") && may.has("ASSIGN_ISSUES")
      ? [
          act("assignees", input, {
            needs: [need("assignee_id", "Assignee", { of: "person" })],
          }),
          ...(isAssigned
            ? [act("assignees", { ...input, assignee_id: null })]
            : []),
        ]
      : []),
  ];
};

/** Asked for on a service desk's request, with nothing chosen beforehand. */
const WHO_READS = need("internal", "Who reads it", {
  of: "boolean",
  values: [
    { id: true, name: "Internal note" },
    { id: false, name: "Reply to the customer" },
  ],
});

export const canDo = (subject: Subject): readonly Action[] => {
  const { isDone, may, moves, thing, title } = subject;
  const { isRequest } = subject.readers;
  const readers = readersOf(subject.readers);
  return [
    ...(may.has("ADD_COMMENTS")
      ? [
          act(
            "comment",
            {
              ...thing,
              names: {
                issue: title,
                // On a request `internal` says it.
                ...(isRequest === false &&
                  readers !== undefined && { seenBy: readers }),
              },
            },
            {
              needs: [
                need("text", "Comment"),
                ...(isRequest === true ? [WHO_READS] : []),
              ],
              why:
                readers === undefined
                  ? whyUnsaid(subject.readers, "Write it in Jira.")
                  : undefined,
            }
          ),
        ]
      : []),
    ...(may.has("TRANSITION_ISSUES") && moves.length > 0
      ? [
          act("move", thing, {
            choices: moves,
            why: moves.every(({ blocked }) => blocked !== undefined)
              ? "Jira asks for something with every move that can't be filled in here. Move it in Jira."
              : undefined,
          }),
        ]
      : []),
    ...edits(subject),
    // It changes nothing for anybody.
    ...(isDone ? [] : [act("watch", { thing })]),
  ];
};

/** What of an answer of `mypermissions` this account has. */
export const mayIn = (
  permissions: Readonly<Record<string, Schema.Json>>
): ReadonlySet<Permission> =>
  new Set(
    PERMISSIONS.filter((name) => {
      const one = permissions[name];
      return Predicate.isObject(one) && one.havePermission === true;
    })
  );
