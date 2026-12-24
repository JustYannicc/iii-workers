import { given } from "connect/service";
// Macros: the canned replies and actions an agent applies to a ticket.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { applyMacro, listMacros, previewMacro } from "./contracts.ts";
import {
  areIncidents,
  exactly,
  fieldTitle,
  groupName,
  heldTo,
  incidentsOf,
  isTicket,
  notFound,
  peopleOf,
  ticketNow,
} from "./held.ts";
import {
  actionsLeft,
  commentIn,
  isAboutMe,
  MacroAction,
  MacroComment,
  wordsLeft,
} from "./macro-actions.ts";
import { listAll } from "./paging.ts";
import { maybe, OneTicket, ticketOf, ticketAt } from "./raw.ts";
import { service } from "./service.ts";
import { inPlaceOf, moves, whole } from "./words.ts";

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
  "due_at",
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

/** What Zendesk works out itself: a difference there is no change of the macro's. */
const DERIVED: ReadonlySet<string> = new Set([
  "comment",
  "encoded_id",
  "generated_timestamp",
  "is_public",
  "raw_subject",
  "updated_at",
  "url",
  "via",
]);

const isText = Schema.is(Schema.String);
const Fields = Schema.Record(Schema.String, Schema.Json);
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
const commentOf = (
  raw: typeof MacroComment.Type | null | undefined,
  files: readonly { readonly id: number; readonly name: string }[]
) => {
  const html = orNull(raw?.html_body);
  const plain = orNull(raw?.body);
  const uploads = raw?.uploads ?? [];
  // Files without any words, or that Zendesk hands no upload for, are not carried: what it takes for
  // a comment with no body is unverified.
  const without = (why: string) =>
    files.map(({ name }) => `file ${whole(name)} ${why}`);
  if (html === null && plain === null) {
    return { left_out: without("without words"), read: null, sent: undefined };
  }
  return {
    left_out:
      uploads.length === 0 ? without("that Zendesk gives no upload for") : [],
    read: {
      files: uploads.length === 0 ? [] : files,
      formatted: html !== null,
      public: raw?.public ?? null,
      text: html ?? plain ?? "",
      uploads: uploads.map((upload) =>
        isText(upload) ? upload : JSON.stringify(upload)
      ),
    },
    sent: given({
      body: html === null ? (plain ?? undefined) : undefined,
      html_body: html ?? undefined,
      public: raw?.public ?? undefined,
      uploads: uploads.length === 0 ? undefined : uploads,
    }),
  };
};

type Value = typeof Schema.Json.Type | undefined;
const isIds = Schema.is(Schema.Array(Schema.Int));

const MacroFiles = Schema.Struct({
  macro_attachments: Schema.Array(
    Schema.Struct({ filename: Schema.String, id: Schema.Int })
  ),
});

/** Who is added to a list of people and who is taken off it, as Zendesk takes them. */
const movesOf = (now: Value, then: Value) => {
  const had = isIds(now) ? now : [];
  const has = isIds(then) ? then : [];
  return [
    ...has
      .filter((id) => !had.includes(id))
      .map((user_id) => ({ action: "put", user_id })),
    ...had
      .filter((id) => !has.includes(id))
      .map((user_id) => ({ action: "delete", user_id })),
  ];
};

const OneMacro = Schema.Struct({
  macro: Schema.Struct({
    actions: Schema.Array(MacroAction),
    title: Schema.String,
  }),
});

/** A value as a person reads it; one that is no plain value whole, as JSON. */
const shown = (value: Value): string => {
  if (value === undefined || value === null) {
    return "nothing";
  }
  return isText(value) ? whole(value) : JSON.stringify(value);
};

const isId = Schema.is(Schema.Int);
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

const CUSTOM_STATUS: Kind = {
  by: "agent_label",
  called: "custom status",
  path: "/api/v2/custom_statuses/{id}.json",
  under: "custom_status",
};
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
  ["custom_status_id", CUSTOM_STATUS],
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

/** What Zendesk says of one of them in a field: its name, unless told another. */
const saidOf = Effect.fnUntraced(function* saidOf(
  account: string | undefined,
  { by, path, under }: Kind,
  id: number
) {
  const answer = yield* exactly({
    account,
    method: "GET",
    params: { id },
    path,
  }).pipe(service.as(Schema.Record(Schema.String, Fields)));
  const said = answer[under]?.[by];
  return isText(said) ? said : yield* notFound("macro");
});

/**
 * Whether a ticket is solved with this outcome. Zendesk may give a new custom status alone, whose
 * category is the status it stands for:
 * https://developer.zendesk.com/api-reference/ticketing/tickets/custom_ticket_statuses/
 */
const isSolvedBy = Effect.fnUntraced(function* isSolvedBy(
  account: string | undefined,
  { custom_status_id: custom, status }: typeof Fields.Type,
  before: Value
) {
  if (status === "solved" || !isId(custom) || custom === before) {
    return status === "solved";
  }
  const category = { ...CUSTOM_STATUS, by: "status_category" };
  return (yield* saidOf(account, category, custom)) === "solved";
});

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
    const gone = isIds(now) ? now.filter((id) => !then.includes(id)) : [];
    const left = yield* peopleOf(account, "macro", gone, { withDeleted: true });
    return [
      `${people} ${names.length === 0 ? "nobody" : names.map(whole).join(", ")}${left.length === 0 ? "" : ` and no longer ${left.map(whole).join(", ")}`}`,
    ];
  }
  if (key === "assignee_id" && isId(then)) {
    const [email = ""] = yield* peopleOf(account, "macro", [then]);
    return [`assignee ${whole(email)}`];
  }
  if (key === "group_id" && isId(then)) {
    return [`group ${whole(yield* groupName(account, then))} (${then})`];
  }
  const kind = NAMED.get(key);
  if (kind !== undefined && isId(then)) {
    const name = yield* saidOf(account, kind, then);
    return [`${kind.called} ${whole(name)} (${then})`];
  }
  if (key === "tags" && isTexts(then)) {
    return moves("tags ", isTexts(now) ? now : [], then);
  }
  if ((key === "custom_fields" || key === "fields") && isValues(then)) {
    const had = isValues(now) ? now : [];
    const told = (id: number, value: Value) => {
      const held = had.find((one) => one.id === id)?.value;
      // Several options at once: the list there takes the place of the one before.
      if (!isTexts(held) || held.length === 0) {
        return shown(value);
      }
      const isNone = value === null || value === undefined;
      return inPlaceOf(
        held,
        isNone || isTexts(value) ? (value ?? null) : undefined,
        shown(value)
      );
    };
    return yield* Effect.all(
      then
        .filter(({ id, value }) =>
          differs(had.find((one) => one.id === id)?.value, value)
        )
        .map(({ id, value }) =>
          fieldTitle(account, id).pipe(
            Effect.map((title) => `${whole(title)} (${id}) ${told(id, value)}`)
          )
        )
    );
  }
  return [`${key.replaceAll("_", " ")} ${shown(then)}`];
});

const myId = (account: string | undefined) =>
  service.send({ account, method: "GET", path: "/api/v2/users/me.json" }).pipe(
    service.as(Schema.Struct({ user: Schema.Struct({ id: Schema.Int }) })),
    Effect.map(({ user }) => user.id)
  );

/** What a macro would do to a ticket: in words for the person, and as it goes to Zendesk. */
const planOf = Effect.fnUntraced(function* planOf(input: {
  readonly account?: string | undefined;
  readonly id: number;
  readonly ticket_id: number;
}) {
  const { account } = input;
  // Read before the macro is worked out: saving is refused if the ticket changed since.
  const before = yield* exactly({
    account,
    method: "GET",
    ...ticketAt(input.ticket_id),
  }).pipe(service.as(Schema.Struct({ ticket: Fields })));
  const stamp = before.ticket.updated_at;
  if (!isText(stamp)) {
    return yield* notFound("ticket");
  }
  const { macro } = yield* exactly({
    account,
    method: "GET",
    params: { id: input.id },
    path: "/api/v2/macros/{id}.json",
  }).pipe(service.as(OneMacro));
  const { result } = yield* exactly({
    account,
    method: "GET",
    params: { id: input.id, ticket_id: input.ticket_id },
    path: `/api/v2/tickets/{ticket_id}/macros/{id}/apply.json`,
  }).pipe(service.as(Applied));
  const { macro_attachments: attached } = yield* exactly({
    account,
    method: "GET",
    params: { id: input.id },
    path: "/api/v2/macros/{id}/attachments.json",
  }).pipe(service.as(MacroFiles));
  // Zendesk's examples put the macro's comment beside the ticket; some answers put it inside, or both.
  const raw = commentIn(result.comment, result.ticket.comment);
  const uploads = raw?.uploads ?? [];
  if (uploads.length > 0 && uploads.length !== attached.length) {
    // What it would attach is not what the macro has: nobody can say what a customer would get.
    return yield* notFound("macro");
  }
  const comment = commentOf(
    raw,
    attached.map(({ filename, id }) => ({ id, name: filename }))
  );
  const isNote = comment.read?.public === false;
  const now: typeof before.ticket = {
    ...before.ticket,
    fields: before.ticket.fields ?? before.ticket.custom_fields ?? null,
  };
  const { ticket: then } = result;
  const me = isAboutMe(macro.actions) ? yield* myId(account) : undefined;
  const changed = Object.keys(then).filter(
    (key) => !DERIVED.has(key) && differs(now[key], then[key])
  );
  // Collaborators are the CCs and followers under their older name: they go as one or the other.
  const isOlder = !("email_cc_ids" in then || "follower_ids" in then);
  const isTold =
    isOlder ||
    changed.includes("email_cc_ids") ||
    changed.includes("follower_ids");
  const changes = CHANGEABLE.filter(
    (key) =>
      changed.includes(key) &&
      (key !== "collaborator_ids" || isOlder) &&
      // Zendesk changes no CCs in the same update as an internal note.
      (key !== "email_cc_ids" || !isNote)
  );
  const words = yield* Effect.all(
    changes.map((key) => wordsOf(account, key, now[key], then[key]))
  );
  const left = changed.filter(
    (key) =>
      !changes.some((one) => one === key) &&
      (key !== "collaborator_ids" || !isTold)
  );
  const {
    email_cc_ids: _cc,
    follower_ids: _followers,
    ...plain
  } = Object.fromEntries(changes.map((key) => [key, then[key]]));
  return {
    changes: given({
      ...plain,
      email_ccs: changes.includes("email_cc_ids")
        ? movesOf(now.email_cc_ids, then.email_cc_ids)
        : undefined,
      followers: changes.includes("follower_ids")
        ? movesOf(now.follower_ids, then.follower_ids)
        : undefined,
    }),
    comment,
    // A change the worker does not know may be an action it does not know too.
    left_out: [
      ...new Set([
        ...left.map((key) =>
          key === "email_cc_ids"
            ? "CCs with an internal note"
            : key.replaceAll("_", " ")
        ),
        ...comment.left_out,
        ...actionsLeft(macro.actions, { after: then, before: now, me }, raw),
        ...wordsLeft(result.comment, result.ticket.comment),
      ]),
    ],
    macro_name: macro.title,
    solves: yield* isSolvedBy(account, then, now.custom_status_id),
    stamp,
    // custom_fields and fields are two names of the same values.
    words: [...new Set(words.flat())],
  };
});

export const previewMacroLive = implement(previewMacro, (input) =>
  Effect.gen(function* previewMacroHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { macro: input.id, ticket: input.ticket_id } });
    const { ticket, ...on } = yield* ticketNow(input.account, input.ticket_id);
    const plan = yield* planOf(input);
    const incidents = yield* incidentsOf(input.account, ticket, plan.solves);
    return {
      ...on,
      ...given({ incidents_now: incidents === 0 ? undefined : incidents }),
      changes: plan.words,
      comment: plan.comment.read,
      left_out: plan.left_out,
      macro_name: plan.macro_name,
    };
  })
);

/** A comment's files, each always written the same way. */
const filesIn = (comment: typeof applyMacro.input.Type.comment) =>
  comment === null
    ? null
    : [comment.files.map(({ id, name }) => [id, name]), comment.uploads];

export const applyMacroLive = implement(applyMacro, (input) =>
  Effect.gen(function* applyMacroHandler() {
    yield* requirePersonApproval(applyMacro);
    const log = yield* EvlogLogger;
    log.set({ zendesk: { macro: input.id, ticket: input.ticket_id } });
    const now = yield* isTicket(input.ticket_id, input);
    const plan = yield* planOf(input);
    yield* areIncidents(input, now, plan.solves);
    yield* heldTo(
      "macro",
      plan.stamp === now.updated_at &&
        plan.macro_name === input.macro_name &&
        !differs(plan.words, input.changes) &&
        !differs(plan.left_out, input.left_out) &&
        plan.comment.read?.text === input.comment?.text &&
        plan.comment.read?.formatted === input.comment?.formatted &&
        plan.comment.read?.public === input.comment?.public &&
        !differs(filesIn(plan.comment.read), filesIn(input.comment))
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
