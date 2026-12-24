// What every change goes through once the person approved it: that the ids in the call still name
// what they read. A number says nothing to a person, so a call carries the subject, the people and
// the names too, and nothing is changed when Zendesk has it otherwise, or does not say.
import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";

import { NotWhatWasApproved } from "./asking.ts";
import { listAll } from "./paging.ts";
import { maybe, RawTicket, ticketAt } from "./raw.ts";
import { service } from "./service.ts";

type What = NotWhatWasApproved["what"];

/**
 * How a change a person approved in api::write, and every read a change is held to, is sent: a
 * redirect within Zendesk is the answer, since nobody can say that where it leads is what they read.
 */
export const exactly = (input: Parameters<typeof service.sendHeld>[0]) =>
  service.sendHeld(input, constUndefined);

export const notFound = (what: What) =>
  Effect.fail(new NotWhatWasApproved({ reason: "not_found", what }));

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (what: What, holds: boolean) =>
  holds
    ? Effect.void
    : Effect.fail(new NotWhatWasApproved({ reason: "reads_otherwise", what }));

const Person = Schema.Struct({
  email: maybe(Schema.String),
  id: Schema.Int,
  name: Schema.String,
});

/** How a person is named in a call: by their address, or by name when Zendesk has none. */
const addressOf = ({ email, name }: typeof Person.Type) =>
  email === undefined || email === null || email === "" ? name : email;

/**
 * What Zendesk calls each of these people, in the order asked; one it leaves out fails. It leaves out
 * deleted ones unless asked for them, whose tokens and sign-ins may outlive them.
 */
export const peopleOf = Effect.fnUntraced(function* peopleOf(
  account: string | undefined,
  what: What,
  ids: readonly number[],
  { withDeleted = false }: { readonly withDeleted?: boolean } = {}
) {
  if (ids.length === 0) {
    return [];
  }
  const { users } = yield* exactly({
    account,
    method: "GET",
    path: "/api/v2/users/show_many.json",
    query: {
      ids: [...new Set(ids)].join(","),
      include_deleted: withDeleted ? "true" : undefined,
    },
  }).pipe(service.as(Schema.Struct({ users: Schema.Array(Person) })));
  return yield* Effect.all(
    ids.map((id) => {
      const person = users.find((one) => one.id === id);
      return person === undefined
        ? notFound(what)
        : Effect.succeed(addressOf(person));
    })
  );
});

export const groupName = (account: string | undefined, id: number) =>
  exactly({
    account,
    method: "GET",
    params: { id },
    path: "/api/v2/groups/{id}.json",
  }).pipe(
    service.as(
      Schema.Struct({ group: Schema.Struct({ name: Schema.String }) })
    ),
    Effect.map(({ group }) => group.name)
  );

export const fieldTitle = (account: string | undefined, id: number) =>
  exactly({
    account,
    method: "GET",
    params: { id },
    path: "/api/v2/ticket_fields/{id}.json",
  }).pipe(
    service.as(
      Schema.Struct({ ticket_field: Schema.Struct({ title: Schema.String }) })
    ),
    Effect.map(({ ticket_field: field }) => field.title)
  );

/** What a call says of the ticket it changes, beside its number. */
export interface OnTicket {
  readonly account?: string | undefined;
  readonly cc_now?: readonly string[] | undefined;
  readonly followers_now?: readonly string[] | undefined;
  readonly requester_now: string;
  readonly subject_now: string;
}

const TicketNow = Schema.Struct({
  ticket: Schema.Struct({
    ...RawTicket.fields,
    email_cc_ids: maybe(Schema.Array(Schema.Int)),
  }),
});

export const sameAddress = (one: string, other: string) =>
  one.toLowerCase() === other.toLowerCase();

/** The same texts, in any order and however often each is given. */
export const sameSet = (one: readonly string[], other: readonly string[]) =>
  one.every((each) => other.includes(each)) &&
  other.every((each) => one.includes(each));

/** The same people, however each address is written. */
export const samePeople = (one: readonly string[], other: readonly string[]) =>
  sameSet(
    one.map((person) => person.toLowerCase()),
    other.map((person) => person.toLowerCase())
  );

/** What a person knows a ticket by: its subject, whom it is for, who is copied in or follows it. */
export const ticketNow = Effect.fnUntraced(function* ticketNow(
  account: string | undefined,
  id: number
) {
  const { ticket } = yield* exactly({
    account,
    method: "GET",
    ...ticketAt(id),
  }).pipe(service.as(TicketNow));
  const { requester_id: requester } = ticket;
  if (ticket.id !== id || requester === undefined || requester === null) {
    return yield* notFound("ticket");
  }
  // An account without the newer CCs has only collaborators, whom Zendesk mails all the same: each
  // of them is among those copied in or those who follow.
  const followers = ticket.follower_ids ?? [];
  const copied = [
    ...new Set([
      ...(ticket.email_cc_ids ?? []),
      ...(ticket.collaborator_ids ?? []).filter(
        (one) => !followers.includes(one)
      ),
    ]),
  ];
  const [requester_now = "", ...others] = yield* peopleOf(account, "ticket", [
    requester,
    ...copied,
    ...followers,
  ]);
  return {
    cc_now: others.slice(0, copied.length),
    followers_now: others.slice(copied.length),
    requester_now,
    subject_now: ticket.subject ?? "",
    ticket,
  };
});

const Incidents = Schema.Struct({
  next_page: maybe(Schema.String),
  tickets: Schema.Array(Schema.Struct({ status: Schema.String })),
});
const SETTLED: ReadonlySet<string> = new Set(["closed", "solved"]);

/**
 * How many other tickets Zendesk solves when this one is: those linked to a problem as incidents and
 * not solved yet. https://support.zendesk.com/hc/en-us/articles/4408835103898
 */
export const incidentsOf = Effect.fnUntraced(function* incidentsOf(
  account: string | undefined,
  ticket: typeof RawTicket.Type,
  isSolving: boolean
) {
  const hasSome = ticket.has_incidents ?? ticket.type === "problem";
  if (!isSolving || !hasSome || SETTLED.has(ticket.status)) {
    return 0;
  }
  const { complete, items } = yield* listAll(
    {
      account,
      params: { ticket_id: ticket.id },
      path: "/api/v2/tickets/{ticket_id}/incidents.json",
      send: exactly,
    },
    Incidents,
    (page) => page.tickets
  );
  return complete
    ? items.filter(({ status }) => !SETTLED.has(status)).length
    : yield* notFound("ticket");
});

/** The incidents solved along with a ticket are as many as the person read. */
export const areIncidents = (
  input: {
    readonly account?: string | undefined;
    readonly incidents_now?: number | undefined;
  },
  ticket: typeof RawTicket.Type,
  isSolving: boolean
) =>
  incidentsOf(input.account, ticket, isSolving).pipe(
    Effect.flatMap((count) =>
      heldTo("ticket", count === (input.incidents_now ?? 0))
    )
  );

/**
 * The ticket is about what the person read, and for whom, with nobody else copied in or following: they are whom
 * Zendesk mails. Hands on the ticket as it is before the change.
 */
export const isTicket = Effect.fnUntraced(function* isTicket(
  id: number,
  {
    account,
    cc_now: cc = [],
    followers_now: followers = [],
    requester_now,
    subject_now,
  }: OnTicket
) {
  const now = yield* ticketNow(account, id);
  yield* heldTo(
    "ticket",
    now.subject_now === subject_now &&
      sameAddress(now.requester_now, requester_now) &&
      samePeople(now.cc_now, cc) &&
      samePeople(now.followers_now, followers)
  );
  return now.ticket;
});

/** The people, the group and the fields a call sets, called what the person read. */
export const areNamed = Effect.fnUntraced(function* areNamed(input: {
  readonly account?: string | undefined;
  readonly assignee_email?: string | undefined;
  readonly assignee_id?: number | null | undefined;
  readonly custom_fields?:
    | readonly { readonly id: number; readonly title: string }[]
    | undefined;
  readonly group_id?: number | null | undefined;
  readonly group_name?: string | undefined;
}) {
  const { account, assignee_id: assignee, group_id: group } = input;
  if (assignee !== undefined && assignee !== null) {
    const [email = ""] = yield* peopleOf(account, "agent", [assignee]);
    yield* heldTo("agent", sameAddress(email, input.assignee_email ?? ""));
  }
  if (group !== undefined && group !== null) {
    yield* heldTo(
      "group",
      (yield* groupName(account, group)) === input.group_name
    );
  }
  yield* Effect.forEach(
    input.custom_fields ?? [],
    ({ id, title }) =>
      fieldTitle(account, id).pipe(
        Effect.flatMap((now) => heldTo("ticket field", now === title))
      ),
    { discard: true }
  );
});
