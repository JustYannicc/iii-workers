// One Zendesk account's tickets in memory, as the list of tickets answers them: the last to change
// first, by cursor, with the metrics beside them. For the event's tests and its proof on an engine.
import type { Answer, Sent } from "connect/testing";

/** A word that stands in every text of every ticket, and may be nowhere else. */
export const WORDS = "confidentialwords";
const SECOND = 1000;

export interface FakeTicket {
  created_at: string;
  readonly id: number;
  /** When its status last changed; null when Zendesk does not say. */
  moved: string | null;
  /** In place of the fields Zendesk sends. */
  odd?: {
    readonly created_at?: string;
    readonly status?: number | string | null;
  };
  status: string;
  updated_at: string;
}

/** Zendesk's clock: whole seconds, moved by the test, or a real one. */
export const fakeClock = (start = "2026-12-20T10:00:00Z") => {
  let now = Date.parse(start);
  return {
    now: () => now,
    pass: (seconds: number) => {
      now += seconds * SECOND;
    },
  };
};
interface Clock {
  readonly now: () => number;
}

const secondOf = (ms: number) =>
  new Date(Math.floor(ms / SECOND) * SECOND)
    .toISOString()
    .replace(".000Z", "Z");

/** A ticket as Zendesk sends it, with the word in every field a person's text can be in. */
const rowOf = ({ moved: _, odd, ...ticket }: FakeTicket) => ({
  ...ticket,
  assignee_id: 7,
  custom_fields: [{ id: 1, value: WORDS }],
  description: `${WORDS} The printer is jammed.`,
  external_id: WORDS,
  fields: [{ id: 1, value: WORDS }],
  priority: WORDS,
  raw_subject: `${WORDS} Printer jam`,
  recipient: `${WORDS}@example.com`,
  requester_id: 901,
  satisfaction_rating: { comment: WORDS, score: WORDS },
  subject: `${WORDS} Printer jam`,
  tags: [WORDS],
  type: WORDS,
  url: `https://${WORDS}.zendesk.com/api/v2/tickets/${ticket.id}.json`,
  via: {
    channel: WORDS,
    source: { from: { address: `${WORDS}@example.com`, name: WORDS } },
  },
  ...odd,
});

/** What Zendesk measures of a ticket, as far as the worker reads it. */
const metric = ({ id, moved }: FakeTicket) => ({
  reopens: 0,
  status_updated_at: moved,
  ticket_id: id,
});

export const fakeTickets = (clock: Clock, firstId = 1) => {
  const tickets: FakeTicket[] = [];
  // Zendesk's cursors handed out: each the place after a ticket, its change time and id.
  const cursors = new Map<
    unknown,
    { readonly at: string; readonly id: number }
  >();
  let nextId = firstId;
  const now = () => secondOf(clock.now());
  const change = (ticket: FakeTicket, status = ticket.status) => {
    ticket.updated_at = now();
    if (status !== ticket.status) {
      ticket.status = status;
      ticket.moved = now();
    }
  };
  const newestFirst = () =>
    tickets.toSorted((a, b) =>
      a.updated_at === b.updated_at
        ? b.id - a.id
        : b.updated_at.localeCompare(a.updated_at)
    );
  return {
    /** Something happens to a ticket: a comment, or another status. */
    change,
    /** A ticket arrives, or one that was there `ago` seconds ago. */
    create: (ago = 0, status = "new"): FakeTicket => {
      const at = secondOf(clock.now() - ago * SECOND);
      const made = {
        created_at: at,
        id: nextId,
        moved: at,
        status,
        updated_at: at,
      };
      nextId += 1;
      tickets.push(made);
      return made;
    },
    list: (
      query: Sent["query"],
      { beside = true, date = true } = {}
    ): Answer => {
      const size = Number(query?.["page[size]"] ?? 100);
      const after = cursors.get(query?.["page[after]"]);
      const rest = newestFirst().filter(
        (each) =>
          after === undefined ||
          each.updated_at < after.at ||
          (each.updated_at === after.at && each.id < after.id)
      );
      const page = rest.slice(0, size);
      const last = page.at(-1);
      const next = last === undefined ? null : `${last.updated_at}|${last.id}`;
      if (last !== undefined) {
        cursors.set(next ?? undefined, { at: last.updated_at, id: last.id });
      }
      const meta = {
        after_cursor: next,
        has_more: rest.length > size,
      };
      return {
        body: beside
          ? { meta, metric_sets: page.map(metric), tickets: page.map(rowOf) }
          : {
              meta,
              tickets: page.map((ticket) => ({
                ...rowOf(ticket),
                metric_set: metric(ticket),
              })),
            },
        headers: date ? { date: new Date(clock.now()).toUTCString() } : {},
        status: 200,
      };
    },
    /** Deletes a ticket: Zendesk's list no longer holds it. */
    remove: (ticket: FakeTicket) => {
      tickets.splice(tickets.indexOf(ticket), 1);
    },
    tickets,
  };
};
export type FakeTickets = ReturnType<typeof fakeTickets>;
