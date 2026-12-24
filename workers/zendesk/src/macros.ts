import { given } from "connect/service";
// Macros: the canned replies and actions an agent applies to a ticket.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { applyMacro, listMacros, previewMacro } from "./contracts.ts";
import {
  fieldTitle,
  groupName,
  heldTo,
  isTicket,
  notFound,
  peopleOf,
  ticketNow,
} from "./held.ts";
import { listAll } from "./paging.ts";
import { maybe, OneTicket, ticketOf, ticketAt } from "./raw.ts";
import { service } from "./service.ts";
import { whole } from "./words.ts";

const MacrosPage = Schema.Struct({
  macros: Schema.Array(
    Schema.Struct({
      description: maybe(Schema.String),
      id: Schema.Int,
      title: Schema.String,
    })
  ),
  next_page: maybe(Schema.String),
});

export const listMacrosLive = implement(listMacros, ({ account }) =>
  Effect.gen(function* listMacrosHandler() {
    const log = yield* EvlogLogger;
    const { complete, items } = yield* listAll(
      { account, path: "/api/v2/macros/active.json" },
      MacrosPage,
      (page) => page.macros
    );
    log.set({ zendesk: { macros: items.length } });
    return {
      complete,
      macros: items.map((raw) => ({
        description: raw.description === "" ? null : (raw.description ?? null),
        id: raw.id,
        title: raw.title,
      })),
    };
  })
);

// What a macro can change on a ticket, as Zendesk shows the ticket after it. Everything else on
// that ticket (ids, times, the requester) is left as it is.
const CHANGEABLE = [
  "assignee_id",
  "brand_id",
  "collaborator_ids",
  "custom_fields",
  "custom_status_id",
  // Who the macro copies in (CCs).
  "email_cc_ids",
  // Zendesk's other name for custom_fields, which its examples of applied macros use.
  "fields",
  "follower_ids",
  "group_id",
  "priority",
  "status",
  "subject",
  "tags",
  "ticket_form_id",
  "type",
] as const;

const isText = Schema.is(Schema.String);
const Fields = Schema.Record(Schema.String, Schema.Json);
const MacroComment = Schema.Struct({
  body: maybe(Schema.String),
  html_body: maybe(Schema.String),
  public: maybe(Schema.Boolean),
  uploads: maybe(Schema.Array(Schema.Json)),
});
const Applied = Schema.Struct({
  result: Schema.Struct({
    comment: maybe(MacroComment),
    ticket: Schema.StructWithRest(
      Schema.Struct({ comment: maybe(MacroComment) }),
      [Fields]
    ),
  }),
});

const orNull = (text: string | null | undefined) =>
  text === undefined || text === "" ? null : text;

/** A macro's comment: as the person reads it, and in the form Zendesk takes it back. */
const commentOf = (raw: typeof MacroComment.Type | null | undefined) => {
  const html = orNull(raw?.html_body);
  const plain = orNull(raw?.body);
  const uploads = raw?.uploads ?? [];
  // A macro that attaches files without any words is not carried: what Zendesk takes for a
  // comment with no body is unverified.
  if (html === null && plain === null) {
    return { left_out: uploads.length, read: null, sent: undefined };
  }
  return {
    left_out: 0,
    read: {
      files: uploads.length,
      formatted: html !== null,
      public: raw?.public ?? null,
      text: html ?? plain ?? "",
    },
    sent: given({
      body: html === null ? (plain ?? undefined) : undefined,
      html_body: html ?? undefined,
      public: raw?.public ?? undefined,
      uploads: uploads.length === 0 ? undefined : uploads,
    }),
  };
};

const MacroName = Schema.Struct({
  macro: Schema.Struct({ title: Schema.String }),
});

type Value = typeof Schema.Json.Type | undefined;

/** A value as a person reads it; one that is no plain value whole, as JSON. */
const shown = (value: Value): string => {
  if (value === undefined || value === null) {
    return "nothing";
  }
  return isText(value) ? whole(value) : JSON.stringify(value);
};

const isId = Schema.is(Schema.Int);
const isIds = Schema.is(Schema.Array(Schema.Int));
const isValues = Schema.is(
  Schema.Array(Schema.Struct({ id: Schema.Int, value: Schema.Json }))
);
const isTexts = Schema.is(Schema.Array(Schema.String));
const differs = (one: Value, other: Value) =>
  JSON.stringify(one ?? null) !== JSON.stringify(other ?? null);

const PEOPLE = new Map([
  ["collaborator_ids", "copied in"],
  ["email_cc_ids", "copied in"],
  ["follower_ids", "followers"],
]);

interface Kind {
  readonly by: string;
  readonly called: string;
  readonly path: string;
  readonly under: string;
}

/** What Zendesk gives by number only, and where it says what that is called. */
const NAMED = new Map<string, Kind>([
  [
    "brand_id",
    {
      by: "name",
      called: "brand",
      path: "/api/v2/brands/{id}.json",
      under: "brand",
    },
  ],
  [
    "custom_status_id",
    {
      by: "agent_label",
      called: "custom status",
      path: "/api/v2/custom_statuses/{id}.json",
      under: "custom_status",
    },
  ],
  [
    "ticket_form_id",
    {
      by: "name",
      called: "form",
      path: "/api/v2/ticket_forms/{id}.json",
      under: "ticket_form",
    },
  ],
]);

/** What one of them is called. */
const calledAt = Effect.fnUntraced(function* calledAt(
  account: string | undefined,
  { by, path, under }: Kind,
  id: number
) {
  const answer = yield* service
    .send({ account, method: "GET", params: { id }, path })
    .pipe(service.as(Schema.Record(Schema.String, Fields)));
  const name = answer[under]?.[by];
  return isText(name) ? name : yield* notFound("macro");
});

const tagWords = (had: readonly string[], then: readonly string[]) => {
  const added = then.filter((tag) => !had.includes(tag));
  const gone = had.filter((tag) => !then.includes(tag));
  return [
    ...(added.length === 0 ? [] : [`add tags ${added.map(whole).join(", ")}`]),
    ...(gone.length === 0
      ? []
      : [`take off tags ${gone.map(whole).join(", ")}`]),
  ];
};

/** One change of a macro, in words, its people, groups and fields by name. */
const wordsOf = Effect.fnUntraced(function* wordsOf(
  account: string | undefined,
  key: string,
  now: Value,
  then: Value
) {
  const people = PEOPLE.get(key);
  if (people !== undefined && isIds(then)) {
    const names = yield* peopleOf(account, "macro", then);
    return [
      `${people} ${names.length === 0 ? "nobody" : names.map(whole).join(", ")}`,
    ];
  }
  if (key === "assignee_id" && isId(then)) {
    const [email = ""] = yield* peopleOf(account, "macro", [then]);
    return [`assignee ${whole(email)}`];
  }
  if (key === "group_id" && isId(then)) {
    return [`group ${whole(yield* groupName(account, then))}`];
  }
  const kind = NAMED.get(key);
  if (kind !== undefined && isId(then)) {
    return [`${kind.called} ${whole(yield* calledAt(account, kind, then))}`];
  }
  if (key === "tags" && isTexts(then)) {
    return tagWords(isTexts(now) ? now : [], then);
  }
  if ((key === "custom_fields" || key === "fields") && isValues(then)) {
    const had = isValues(now) ? now : [];
    return yield* Effect.all(
      then
        .filter(({ id, value }) =>
          differs(had.find((one) => one.id === id)?.value, value)
        )
        .map(({ id, value }) =>
          fieldTitle(account, id).pipe(
            Effect.map((title) => `${whole(title)} (${id}) ${shown(value)}`)
          )
        )
    );
  }
  return [`${key.replaceAll("_", " ")} ${shown(then)}`];
});

/** What a macro would do to a ticket: in words for the person, and as it goes to Zendesk. */
const planOf = Effect.fnUntraced(function* planOf(input: {
  readonly account?: string | undefined;
  readonly id: number;
  readonly ticket_id: number;
}) {
  const { account } = input;
  // Read before the macro is worked out: saving is refused if the ticket changed since.
  const before = yield* service
    .send({ account, method: "GET", ...ticketAt(input.ticket_id) })
    .pipe(service.as(Schema.Struct({ ticket: Fields })));
  const stamp = before.ticket.updated_at;
  if (!isText(stamp)) {
    return yield* notFound("ticket");
  }
  const { macro } = yield* service
    .send({
      account,
      method: "GET",
      params: { id: input.id },
      path: "/api/v2/macros/{id}.json",
    })
    .pipe(service.as(MacroName));
  const { result } = yield* service
    .send({
      account,
      method: "GET",
      params: { id: input.id, ticket_id: input.ticket_id },
      path: `/api/v2/tickets/{ticket_id}/macros/{id}/apply.json`,
    })
    .pipe(service.as(Applied));
  const now = before.ticket;
  // Zendesk hands the whole ticket back; only what differs from it now is a change.
  const changes = Object.fromEntries(
    CHANGEABLE.filter(
      (key) =>
        key in result.ticket &&
        differs(
          key === "fields" ? (now.fields ?? now.custom_fields) : now[key],
          result.ticket[key]
        )
    ).map((key) => [key, result.ticket[key]])
  );
  const words = yield* Effect.all(
    Object.entries(changes).map(([key, then]) =>
      wordsOf(
        account,
        key,
        key === "fields" ? (now.fields ?? now.custom_fields) : now[key],
        then
      )
    )
  );
  // Zendesk's examples put the macro's comment beside the ticket; some answers put it inside.
  const comment = commentOf(result.comment ?? result.ticket.comment);
  return {
    changes,
    comment,
    macro_name: macro.title,
    stamp,
    words: [
      // custom_fields and fields are two names of the same values.
      ...new Set(words.flat()),
      ...(comment.left_out === 0
        ? []
        : [
            `leave out its ${comment.left_out} files, which come without words`,
          ]),
    ],
  };
});

export const previewMacroLive = implement(previewMacro, (input) =>
  Effect.gen(function* previewMacroHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { macro: input.id, ticket: input.ticket_id } });
    const { ticket: _ticket, ...on } = yield* ticketNow(
      input.account,
      input.ticket_id
    );
    const plan = yield* planOf(input);
    return {
      ...on,
      changes: plan.words,
      comment: plan.comment.read,
      macro_name: plan.macro_name,
    };
  })
);

export const applyMacroLive = implement(applyMacro, (input) =>
  Effect.gen(function* applyMacroHandler() {
    yield* requirePersonApproval(applyMacro);
    const log = yield* EvlogLogger;
    log.set({ zendesk: { macro: input.id, ticket: input.ticket_id } });
    const now = yield* isTicket(input.ticket_id, input);
    const plan = yield* planOf(input);
    yield* heldTo(
      "macro",
      plan.stamp === now.updated_at &&
        plan.macro_name === input.macro_name &&
        !differs(plan.words, input.changes) &&
        plan.comment.read?.text === input.comment?.text &&
        plan.comment.read?.formatted === input.comment?.formatted &&
        plan.comment.read?.public === input.comment?.public &&
        plan.comment.read?.files === input.comment?.files
    );
    const { ticket } = yield* service
      .send({
        account: input.account,
        body: {
          ticket: given({
            ...plan.changes,
            comment: plan.comment.sent,
            safe_update: true,
            updated_stamp: plan.stamp,
          }),
        },
        method: "PUT",
        ...ticketAt(input.ticket_id),
      })
      .pipe(service.as(OneTicket));
    return ticketOf(ticket);
  })
);
