/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What Trello hands back, with the fields this worker stands behind and Trello's own names for
// them. Trello sends more; whatever is not named here is dropped when an answer is decoded.
import { Id } from "connect/service";
import { Schema } from "effect";

/** Trello's `fields` parameter for a struct: its keys but `id`, which always comes. */
export const fieldsOf = (struct: { readonly fields: object }) =>
  Object.keys(struct.fields)
    .filter((key) => key !== "id")
    .join(",");

export const Member = Schema.Struct({
  fullName: Schema.String,
  id: Id,
  url: Schema.String,
  username: Schema.String,
});
export type Member = typeof Member.Type;

export const Board = Schema.Struct({
  closed: Schema.Boolean.annotate({ description: "Whether it is archived." }),
  dateLastActivity: Schema.NullOr(Schema.String),
  desc: Schema.String,
  id: Id,
  idOrganization: Schema.NullOr(Schema.String).annotate({
    description: "The Workspace it belongs to, if any.",
  }),
  name: Schema.String,
  prefs: Schema.optionalKey(
    Schema.Struct({
      permissionLevel: Schema.String.annotate({
        description:
          "Who sees it: private (its members), org (its whole Workspace), or public (anyone on the internet).",
      }),
    })
  ),
  url: Schema.String,
});
export type Board = typeof Board.Type;

export const List = Schema.Struct({
  closed: Schema.Boolean.annotate({ description: "Whether it is archived." }),
  id: Id,
  idBoard: Id,
  name: Schema.String,
  pos: Schema.Finite.annotate({
    description: "Its place on the board; lower comes first.",
  }),
});
export type List = typeof List.Type;

/** Trello's 30 label colors: ten, each also light and dark. */
export const LabelColor = Schema.Literals(
  (
    [
      "yellow",
      "purple",
      "blue",
      "red",
      "green",
      "orange",
      "black",
      "sky",
      "pink",
      "lime",
    ] as const
  ).flatMap((color) => [color, `${color}_light`, `${color}_dark`] as const)
);

export const Label = Schema.Struct({
  color: Schema.NullOr(Schema.String),
  id: Id,
  name: Schema.NullOr(Schema.String),
});

export const Card = Schema.Struct({
  closed: Schema.Boolean.annotate({ description: "Whether it is archived." }),
  dateLastActivity: Schema.String,
  desc: Schema.String.annotate({ description: "The description, Markdown." }),
  due: Schema.NullOr(Schema.String).annotate({
    description: "When it is due, as an ISO 8601 time.",
  }),
  dueComplete: Schema.Boolean,
  id: Id,
  idBoard: Id,
  idLabels: Schema.Array(Id),
  idList: Id,
  idMembers: Schema.Array(Id).annotate({
    description: "The members on the card.",
  }),
  labels: Schema.Array(Label),
  name: Schema.String,
  pos: Schema.Finite.annotate({
    description: "Its place in its list; lower comes first.",
  }),
  url: Schema.String,
});
export type Card = typeof Card.Type;

export const Comment = Schema.Struct({
  date: Schema.String,
  id: Id,
  text: Schema.String,
});
export type Comment = typeof Comment.Type;

/** Who wrote or did something. Trello leaves it out for someone who deleted their account. */
export const By = Schema.Struct({
  fullName: Schema.NullOr(Schema.String),
  id: Id,
  username: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** One line of a checklist. */
export const CheckItem = Schema.Struct({
  due: Schema.optionalKey(Schema.NullOr(Schema.String)),
  id: Id,
  idMember: Schema.optionalKey(Schema.NullOr(Schema.String)).annotate({
    description: "The member it is assigned to, null for nobody.",
  }),
  name: Schema.String,
  state: Schema.Literals(["complete", "incomplete"]).annotate({
    description: "complete when it is ticked.",
  }),
});

export const Checklist = Schema.Struct({
  checkItems: Schema.Array(CheckItem),
  id: Id,
  name: Schema.String,
});

export const Attachment = Schema.Struct({
  date: Schema.String,
  id: Id,
  isUpload: Schema.Boolean.annotate({
    description: "true for a file kept at Trello, false for a link.",
  }),
  name: Schema.String,
  url: Schema.String,
});
