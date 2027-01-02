// Changing tickets. Every change to one runs the account's triggers, which mail the requester, the
// people copied in, the assignee or a group, so each asks the person first and says in one line
// what is sent, on which ticket, and whom it can reach.
import { Schema } from "effect";
import { quotedText } from "person-approval/line";

import { AskFailure, asking, changesNothing, closed } from "./asking.ts";
import { inPlaceOf } from "./changed.ts";
import {
  READS,
  about,
  copied,
  named,
  noPlaceholder,
  onTicket,
  saying,
  solvesNone,
  solvesToo,
  ticketId,
  personSaid,
} from "./on-ticket.ts";
import { service } from "./service.ts";
import { Ticket, ZendeskId } from "./shapes.ts";
import {
  addressSaid,
  fitted,
  fittedOrBrief,
  listing,
  quoted,
  whole,
} from "./words.ts";

const { account } = service;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));
const Said = Schema.String.check(Schema.isMinLength(1));

const Status = Schema.Literals(["new", "open", "pending", "hold", "solved"]);
const Priority = Schema.Literals(["low", "normal", "high", "urgent"]);
const Kind = Schema.Literals(["problem", "incident", "question", "task"]);
const Tags = Schema.Array(Said);
const Email = Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u));

const FieldValue = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
  Schema.Array(Schema.String),
]);
const fieldSet = {
  id: ZendeskId,
  title: Said.annotate({
    description: `What the field is called, from zendesk::ticket-fields::list. ${READS}`,
  }),
  value: FieldValue.annotate({
    description:
      "Text, a number, true or false, a drop-down option's value, a list of values for a multi-select, or null to clear it.",
  }),
};
const CustomFields = Schema.Array(closed(Schema.Struct(fieldSet)));
const ChangedFields = Schema.Array(
  closed(
    Schema.Struct({
      ...fieldSet,
      value_now: optional(
        Schema.Array(Schema.String),
        `For a multi-select that holds something: every value it holds now, as zendesk::tickets::get gives it, since the list given takes the place of all of them. ${READS}`
      ),
    })
  )
);

/** Whom the ticket is assigned to, by id and by what the person reads. */
const assigned = {
  assignee_email: optional(
    Said,
    `The agent's email address; needed with assignee_id. ${READS}`
  ),
  group_name: optional(
    Said,
    `What the group is called; needed with group_id. ${READS}`
  ),
};

interface Set {
  readonly assignee_email?: string | undefined;
  readonly assignee_id?: number | null | undefined;
  readonly custom_fields?: typeof ChangedFields.Type | undefined;
  readonly group_id?: number | null | undefined;
  readonly group_name?: string | undefined;
  readonly priority?: string | undefined;
  readonly status?: string | undefined;
  readonly type?: string | undefined;
}

const isText = Schema.is(Schema.String);
const isList = Schema.is(Schema.Array(Schema.String));
const isId = Schema.is(ZendeskId);

const valueOf = (value: typeof FieldValue.Type, most: number) => {
  if (isText(value)) {
    return quoted(value, most, quotedText);
  }
  return isList(value) ? named(value) : String(value ?? "nothing");
};

/** Every text a call sets a custom field to. */
const textsOf = ({ custom_fields: fields = [] }: Set) =>
  fields.flatMap(({ value }) => {
    if (isText(value)) {
      return [value];
    }
    return isList(value) ? value : [];
  });

/** Whom or what an id stands for, as `said`, or that it is taken away. */
const standsFor = (
  id: number | null | undefined,
  said: string,
  what: string,
  none: string
) => {
  if (id === undefined) {
    return;
  }
  return id === null ? none : `${what} ${said} (${id})`;
};

const setting = (input: Set, most: number) =>
  listing(
    input.status !== undefined && `status ${input.status}`,
    input.priority !== undefined && `priority ${input.priority}`,
    input.type !== undefined && `type ${input.type}`,
    standsFor(
      input.assignee_id,
      personSaid(input.assignee_email ?? "", most),
      "assignee",
      "assigned to nobody"
    ),
    standsFor(
      input.group_id,
      whole(input.group_name ?? ""),
      "group",
      "no group"
    ),
    ...(input.custom_fields ?? []).map(
      ({ id, title, value, value_now: now = [] }) =>
        `${whole(title)} (${id}) ${now.length === 0 ? valueOf(value, most) : inPlaceOf(now, value === null || isList(value) ? value : undefined, valueOf(value, most))}`
    )
  );

/** An id and its name go together; null names nobody. */
const together = (input: Set) => {
  if (isId(input.assignee_id) !== (input.assignee_email !== undefined)) {
    return "assignee_id and assignee_email go together";
  }
  return isId(input.group_id) === (input.group_name !== undefined)
    ? undefined
    : "group_id and group_name go together";
};

const Requester = Schema.Union([
  closed(
    Schema.Struct({
      email: Email,
      name: Schema.optionalKey(Said),
    })
  ),
  closed(
    Schema.Struct({
      called: Said.annotate({
        description: `Their email address, or their name when Zendesk has none. ${READS}`,
      }),
      id: ZendeskId,
    })
  ),
]);

const requesterOf = (
  requester: typeof Requester.Type | undefined,
  isBrief: boolean,
  most: number
) => {
  if (requester === undefined) {
    return "you";
  }
  return "id" in requester
    ? `${personSaid(requester.called, most)} (${requester.id})`
    : `${addressSaid(requester.email, most)}${requester.name === undefined ? "" : ` (${whole(requester.name)})`}${isBrief ? "" : " (added if new)"}`;
};

export const { contract: createTicket, describe: describeCreateTicket } =
  asking({
    title: "Create a ticket",
    description:
      "Opens a Zendesk ticket. The first comment is public unless public is false; without a requester, the person is the requester. Zendesk mails whoever the account's triggers say, the requester among them.",
    error: AskFailure,
    id: "zendesk::tickets::create",
    input: Schema.Struct({
      account,
      assignee_id: optional(ZendeskId, "The agent to assign it to."),
      ...assigned,
      body: Said.annotate({ description: "The first comment." }),
      custom_fields: optional(CustomFields, "Custom fields to set."),
      group_id: optional(ZendeskId, "The group to assign it to."),
      priority: optional(Priority, "How urgent it is."),
      public: optional(
        Schema.Boolean,
        "false to make the first comment an internal note. true unless given."
      ),
      requester: optional(
        Requester,
        "Who it is for: an email address (and name) Zendesk finds the user by, or adds one with; or a user's id and what they are called."
      ),
      status: optional(Status, "new unless given."),
      subject: Said,
      tags: optional(Tags, "Tags to put on it."),
      type: optional(Kind, "What kind of ticket it is."),
    }),
    // A requester Zendesk does not have gets a profile:
    // https://developer.zendesk.com/documentation/ticketing/managing-tickets/creating-and-updating-tickets#creating-a-ticket-with-a-new-requester
    line: (input) =>
      fittedOrBrief((most, isBrief) => {
        const more = listing(
          setting(input, most),
          input.tags !== undefined && `tags ${named(input.tags)}`
        );
        return `Open the Zendesk ticket ${quoted(input.subject, most)} for ${requesterOf(input.requester, isBrief, most)}, ${input.public === false ? "with the internal note" : "saying in PUBLIC"} ${saying(input.body, most)}${more === "" ? "" : `; ${more}`}. Zendesk may mail them and its agents`;
      }, input.account),
    output: Ticket,
    wrong: (input) =>
      together(input) ??
      noPlaceholder(
        input.subject,
        input.body,
        input.requester !== undefined && "name" in input.requester
          ? input.requester.name
          : undefined,
        ...(input.tags ?? []),
        ...textsOf(input)
      ),
  });

export const { contract: updateTicket, describe: describeUpdateTicket } =
  asking({
    title: "Change a ticket",
    description:
      "Changes a Zendesk ticket's fields: status, priority, type, assignee, group, tags, subject, due date and custom fields. Any change can make Zendesk mail the requester, those copied in, the assignee or a group. Solving a problem ticket solves its incidents too: give incidents_now. What the ticket was comes back in before. To reply or add a note, use zendesk::comments::create.",
    error: AskFailure,
    id: "zendesk::tickets::update",
    input: Schema.Struct({
      account,
      add_tags: optional(Tags, "Tags to add, keeping the others."),
      assignee_id: optional(
        Schema.NullOr(ZendeskId),
        "The agent to assign it to; null to unassign."
      ),
      ...assigned,
      ...onTicket,
      custom_fields: optional(ChangedFields, "Custom fields to set."),
      due_at: optional(
        Schema.NullOr(Schema.String),
        "When a task is due, as an ISO 8601 time; null to clear."
      ),
      group_id: optional(
        Schema.NullOr(ZendeskId),
        "The group to assign it to."
      ),
      id: ticketId,
      priority: optional(Priority, "How urgent it is."),
      remove_tags: optional(Tags, "Tags to take off."),
      status: optional(Status, "Its new status."),
      subject: optional(Said, "A new subject."),
      type: optional(Kind, "What kind of ticket it is."),
      updated_at: optional(
        Schema.String,
        "The ticket's updated_at as it was read. When given, nothing changes if anybody changed the ticket since."
      ),
    }),
    line: (input) =>
      fitted(
        (most) =>
          `Change ${about(input.id, input, most)}${copied(input, most)}: ${listing(
            setting(input, most),
            input.subject !== undefined &&
              `subject ${quoted(input.subject, most)}`,
            input.due_at !== undefined &&
              (input.due_at === null
                ? "no due date"
                : `due ${whole(input.due_at)}`),
            input.add_tags !== undefined && `add tags ${named(input.add_tags)}`,
            input.remove_tags !== undefined &&
              `take off tags ${named(input.remove_tags)}`
          )}${input.updated_at === undefined ? "" : `, if unchanged since ${whole(input.updated_at)}`}. ${solvesToo(input.incidents_now, false)}They and agents may be mailed`,
        input.account
      ),
    output: Schema.Struct({
      ...Ticket.fields,
      before: Ticket.annotate({
        description: "The ticket as it was before the change.",
      }),
    }),
    wrong: (input) =>
      changesNothing(Object.keys(input), [
        "account",
        "cc_now",
        "followers_now",
        "id",
        "incidents_now",
        "requester_now",
        "subject_now",
        "updated_at",
      ]) ??
      together(input) ??
      solvesNone(input) ??
      noPlaceholder(
        input.subject,
        ...(input.add_tags ?? []),
        ...textsOf(input)
      ),
  });

export const { contract: createComment, describe: describeCreateComment } =
  asking({
    title: "Reply to a ticket",
    description:
      "Replies on a Zendesk ticket, or adds an internal note: public true sends the requester and those copied in an email, public false is seen by agents only, who may be mailed. It may set the status in the same update, as Submit as Solved does; solving a problem ticket solves its incidents too, with this comment on each: give incidents_now.",
    error: AskFailure,
    id: "zendesk::comments::create",
    input: Schema.Struct({
      account,
      body: Said.annotate({ description: "What to say, as text." }),
      ...onTicket,
      public: Schema.Boolean.annotate({
        description:
          "true for a reply the requester sees, false for an internal note.",
      }),
      status: optional(Status, "The status to set with it."),
      ticket_id: ticketId,
      uploads: optional(
        Schema.Array(
          closed(
            Schema.Struct({
              file_name: Said.annotate({
                description:
                  "The file's name, as zendesk::uploads::create answered it. The person reads it when approving, and nothing is sent when that upload was called otherwise.",
              }),
              upload: Said.annotate({
                description:
                  "The token zendesk::uploads::create gave for it. One this worker did not upload since it started, or longer than an hour ago, is refused: upload the file again.",
              }),
            })
          )
        ),
        "Files to attach, each with its token from zendesk::uploads::create."
      ),
    }),
    line: (input) =>
      fittedOrBrief(
        (most, isBrief) =>
          `${input.public ? "Reply in PUBLIC on" : "Add an internal note to"} ${about(input.ticket_id, input, most, isBrief)}${copied(input, most)}: ${saying(input.body, most)}${
            (input.uploads ?? []).length === 0
              ? ""
              : `, files ${(input.uploads ?? []).map(({ file_name: name, upload }) => `${whole(name)} (${quoted(upload, 12)})`).join(", ")}`
          }${input.status === undefined ? "" : `, status ${input.status}`}. ${solvesToo(input.incidents_now, true, isBrief)}${input.public ? "They are mailed" : "Agents may be mailed"}`,
        input.account
      ),
    output: Ticket,
    wrong: (input) => solvesNone(input) ?? noPlaceholder(input.body),
  });
