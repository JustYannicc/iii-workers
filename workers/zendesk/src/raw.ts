/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What Zendesk answers, as far as the worker reads it, and how it becomes the worker's shapes.
// Zendesk leaves fields out, or sends null, depending on the ticket's channel and the account's
// features, so nearly everything is optional here and made explicit (null, []) on the way out.
import { Schema } from "effect";

import type { Ticket, TicketSummary } from "./shapes.ts";

export const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));
const Ids = Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Int)));

export const RawTicket = Schema.Struct({
  assignee_id: maybe(Schema.Int),
  brand_id: maybe(Schema.Int),
  collaborator_ids: Ids,
  created_at: Schema.String,
  custom_fields: maybe(
    Schema.Array(Schema.Struct({ id: Schema.Int, value: Schema.Unknown }))
  ),
  description: maybe(Schema.String),
  due_at: maybe(Schema.String),
  follower_ids: Ids,
  group_id: maybe(Schema.Int),
  has_incidents: maybe(Schema.Boolean),
  id: Schema.Int,
  organization_id: maybe(Schema.Int),
  priority: maybe(Schema.String),
  problem_id: maybe(Schema.Int),
  requester_id: maybe(Schema.Int),
  status: Schema.String,
  subject: maybe(Schema.String),
  submitter_id: maybe(Schema.Int),
  tags: maybe(Schema.Array(Schema.String)),
  ticket_form_id: maybe(Schema.Int),
  type: maybe(Schema.String),
  updated_at: Schema.String,
  url: maybe(Schema.String),
  via: maybe(Schema.Struct({ channel: maybe(Schema.String) })),
});
export type RawTicket = typeof RawTicket.Type;

/** A ticket, its id in params. */
export const ticketAt = (id: number) => ({
  params: { id },
  path: "/api/v2/tickets/{id}.json",
});

/**
 * Where a person opens a ticket: its API address names the account's own subdomain
 * (https://acme.zendesk.com/api/v2/tickets/7.json), and the agent workspace is at /agent/tickets/7.
 */
export const linkOf = (url: string | null | undefined, id: number) => {
  if (typeof url !== "string" || !URL.canParse(url)) {
    return null;
  }
  return `${new URL(url).origin}/agent/tickets/${id}`;
};

const or = <A>(value: A | null | undefined): A | null => value ?? null;

export const summaryOf = (raw: RawTicket): TicketSummary => ({
  assignee_id: or(raw.assignee_id),
  created_at: raw.created_at,
  group_id: or(raw.group_id),
  id: raw.id,
  link: linkOf(raw.url, raw.id),
  organization_id: or(raw.organization_id),
  priority: or(raw.priority),
  requester_id: or(raw.requester_id),
  status: raw.status,
  subject: raw.subject ?? "",
  tags: raw.tags ?? [],
  type: or(raw.type),
  updated_at: raw.updated_at,
});

export const ticketOf = (raw: RawTicket): Ticket => ({
  ...summaryOf(raw),
  brand_id: or(raw.brand_id),
  channel: or(raw.via?.channel),
  collaborator_ids: raw.collaborator_ids ?? [],
  custom_fields: raw.custom_fields ?? [],
  description: raw.description ?? "",
  due_at: or(raw.due_at),
  follower_ids: raw.follower_ids ?? [],
  problem_id: or(raw.problem_id),
  submitter_id: or(raw.submitter_id),
  ticket_form_id: or(raw.ticket_form_id),
});

export const OneTicket = Schema.Struct({ ticket: RawTicket });

export const RawAttachment = Schema.Struct({
  content_type: maybe(Schema.String),
  content_url: maybe(Schema.String),
  file_name: maybe(Schema.String),
  id: Schema.Int,
  size: maybe(Schema.Int),
});
export type RawAttachment = typeof RawAttachment.Type;

export const attachmentOf = (raw: RawAttachment) => ({
  content_type: raw.content_type ?? "application/octet-stream",
  file_name: raw.file_name ?? "",
  id: raw.id,
  size: raw.size ?? 0,
});

export const RawUser = Schema.Struct({
  created_at: Schema.String,
  email: maybe(Schema.String),
  id: Schema.Int,
  last_login_at: maybe(Schema.String),
  locale: maybe(Schema.String),
  name: Schema.String,
  notes: maybe(Schema.String),
  organization_id: maybe(Schema.Int),
  phone: maybe(Schema.String),
  role: Schema.String,
  suspended: maybe(Schema.Boolean),
  tags: maybe(Schema.Array(Schema.String)),
  time_zone: maybe(Schema.String),
});

export const OneUser = Schema.Struct({ user: RawUser });

export const userOf = (raw: typeof RawUser.Type) => ({
  created_at: raw.created_at,
  email: or(raw.email),
  id: raw.id,
  last_login_at: or(raw.last_login_at),
  locale: or(raw.locale),
  name: raw.name,
  notes: raw.notes === "" ? null : or(raw.notes),
  organization_id: or(raw.organization_id),
  phone: or(raw.phone),
  role: raw.role,
  suspended: raw.suspended ?? false,
  tags: raw.tags ?? [],
  time_zone: or(raw.time_zone),
});
