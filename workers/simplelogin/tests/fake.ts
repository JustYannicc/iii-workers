/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A small SimpleLogin, in memory, answering the requests this worker sends the way SimpleLogin's
// API does (its docs, and its code where the two differ): aliases with the host names they were
// made for, contacts, mailboxes, custom domains, settings. Enough to run every function's flow,
// not a copy of SimpleLogin's rules.
import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";

interface Alias {
  id: number;
  email: string;
  enabled: boolean;
  note: string | null;
  name: string | null;
  pinned: boolean;
  disable_pgp: boolean;
  mailbox_ids: readonly number[];
  hostnames: string[];
}

interface Contact {
  id: number;
  alias_id: number;
  contact: string;
  block_forward: boolean;
}

// Every body field the worker sends, so a request's body is read without guessing its type.
const Body = Schema.Struct({
  alias_generator: Schema.optionalKey(Schema.String),
  alias_prefix: Schema.optionalKey(Schema.String),
  catch_all: Schema.optionalKey(Schema.Boolean),
  contact: Schema.optionalKey(Schema.String),
  default: Schema.optionalKey(Schema.Boolean),
  disable_pgp: Schema.optionalKey(Schema.Boolean),
  email: Schema.optionalKey(Schema.String),
  mailbox_ids: Schema.optionalKey(Schema.Array(Schema.Int)),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  note: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pinned: Schema.optionalKey(Schema.Boolean),
  query: Schema.optionalKey(Schema.String),
  random_prefix_generation: Schema.optionalKey(Schema.Boolean),
  signed_suffix: Schema.optionalKey(Schema.String),
  transfer_aliases_to: Schema.optionalKey(Schema.Int),
});
type Body = typeof Body.Type;
const bodyOf = (sent: Sent): Body =>
  Schema.decodeUnknownSync(Body)(sent.body ?? {});

const T = 1_765_400_000;
const SUFFIXES = [
  {
    is_custom: false,
    is_premium: false,
    signed_suffix: ".cat@example.net.SIG1",
    suffix: ".cat@example.net",
  },
  {
    is_custom: true,
    is_premium: false,
    signed_suffix: "@example.org.SIG2",
    suffix: "@example.org",
  },
];

const ok = (body: Answer["body"], status = 200): Answer => ({ body, status });
const refused = (error: string, status = 400): Answer => ({
  body: { error },
  status,
});
const FORBIDDEN = refused("Forbidden", 403);

const serializeContact = (contact: Contact, existed = false) => ({
  block_forward: contact.block_forward,
  contact: contact.contact,
  creation_date: "2026-12-10 21:00:00+00:00",
  creation_timestamp: T,
  existed,
  id: contact.id,
  last_email_sent_date: null,
  last_email_sent_timestamp: null,
  reverse_alias: `"${contact.contact.replace("@", " at ")}" <ra+${contact.id}@example.net>`,
  reverse_alias_address: `ra+${contact.id}@example.net`,
});

const DOMAIN = {
  catch_all: false,
  creation_date: "2026-12-10 21:00:00+00:00",
  creation_timestamp: T,
  domain_name: "example.org",
  id: 7,
  is_verified: true,
  mailboxes: [{ email: "me@example.com", id: 1 }],
  name: null,
  nb_alias: 0,
  random_prefix_generation: false,
};

const USER = {
  can_create_reverse_alias: true,
  connected_proton_address: null,
  email: "me@example.com",
  in_trial: false,
  is_premium: true,
  max_alias_free_plan: 10,
  name: "",
  profile_picture_url: null,
  trial_end_timestamp: null,
};

export const fakeSimpleLogin = () => {
  let next = 100;
  const mailboxes = [
    { email: "me@example.com", id: 1, verified: true },
    { email: "other@example.com", id: 2, verified: true },
  ];
  let defaultMailbox = 1;
  const aliases: Alias[] = [];
  const contacts: Contact[] = [];
  const settings = {
    alias_generator: "word",
    notification: true,
    random_alias_default_domain: "example.net",
    random_alias_suffix: "random_string",
    sender_format: "AT",
  };

  const mailboxOf = (id: number) => ({
    email: mailboxes.find((one) => one.id === id)?.email ?? "",
    id,
  });
  const serialize = (alias: Alias) => ({
    creation_date: "2026-12-10 21:00:00+00:00",
    creation_timestamp: T,
    disable_pgp: alias.disable_pgp,
    email: alias.email,
    enabled: alias.enabled,
    id: alias.id,
    latest_activity: null,
    mailbox: mailboxOf(alias.mailbox_ids[0] ?? defaultMailbox),
    mailboxes: alias.mailbox_ids.map(mailboxOf),
    name: alias.name,
    nb_block: 0,
    nb_forward: 0,
    nb_reply: 0,
    note: alias.note,
    pinned: alias.pinned,
    support_pgp: false,
  });
  const make = (
    email: string,
    body: Body,
    mailbox_ids: readonly number[],
    hostname: string | undefined
  ) => {
    next += 1;
    const alias: Alias = {
      disable_pgp: false,
      email,
      enabled: true,
      hostnames: hostname === undefined ? [] : [hostname],
      id: next,
      mailbox_ids,
      name: body.name ?? null,
      note: body.note ?? null,
      pinned: false,
    };
    aliases.unshift(alias);
    return alias;
  };

  const aliasOptions = (hostname: string | undefined) => {
    const used =
      hostname === undefined
        ? undefined
        : aliases.find((one) => one.hostnames.includes(hostname));
    const offer = {
      can_create: true,
      prefix_suggestion: hostname?.split(".").at(-2) ?? "",
      suffixes: SUFFIXES,
    };
    return ok(
      used === undefined
        ? offer
        : { ...offer, recommendation: { alias: used.email, hostname } }
    );
  };

  const newAlias = (sent: Sent, body: Body): Answer => {
    const query = sent.query ?? {};
    if (sent.path === "/api/alias/random/new") {
      const word = query.mode === "uuid" ? "0f6a3c2e" : "brave_otter";
      const made = make(
        `${word}${next + 1}@example.net`,
        body,
        [defaultMailbox],
        query.hostname
      );
      return ok({ alias: made.email, ...serialize(made) }, 201);
    }
    const suffix = SUFFIXES.find(
      (one) => one.signed_suffix === body.signed_suffix
    );
    if (suffix === undefined) {
      return refused("Tampered suffix");
    }
    const email = `${body.alias_prefix ?? ""}${suffix.suffix}`;
    if (aliases.some((one) => one.email === email)) {
      return refused(`alias ${email} already exists`, 409);
    }
    return ok(
      serialize(make(email, body, body.mailbox_ids ?? [], query.hostname)),
      201
    );
  };

  const listAliases = (sent: Sent, body: Body): Answer => {
    const query = sent.query ?? {};
    const page = Number(query.page_id);
    const search = body.query;
    const found = aliases.filter(
      (one) =>
        (search === undefined ||
          one.email.includes(search) ||
          (one.note ?? "").includes(search)) &&
        (query.pinned === undefined || one.pinned) &&
        (query.enabled === undefined || one.enabled) &&
        (query.disabled === undefined || !one.enabled)
    );
    return ok({
      aliases: found.slice(page * 20, page * 20 + 20).map(serialize),
    });
  };

  const aliasContacts = (alias: Alias, sent: Sent, body: Body): Answer => {
    if (sent.method === "GET") {
      const page = Number(sent.query?.page_id);
      const found = contacts.flatMap((one) =>
        one.alias_id === alias.id ? [serializeContact(one)] : []
      );
      return ok({ contacts: found.slice(page * 20, page * 20 + 20) });
    }
    const address = body.contact ?? "";
    if (!/@[^@\s]+\.[^@\s]+>?$/u.test(address)) {
      return refused(`${address} is not a valid email address`);
    }
    const known = contacts.find(
      (one) => one.alias_id === alias.id && one.contact === address
    );
    if (known !== undefined) {
      return ok(serializeContact(known, true));
    }
    next += 1;
    const made = {
      alias_id: alias.id,
      block_forward: false,
      contact: address,
      id: next,
    };
    contacts.push(made);
    return ok(serializeContact(made), 201);
  };

  const oneAlias = (
    alias: Alias,
    sent: Sent,
    body: Body,
    action: string | undefined
  ): Answer => {
    if (action === "toggle") {
      alias.enabled = !alias.enabled;
      return ok({ enabled: alias.enabled });
    }
    if (action === "activities") {
      return ok({
        activities: [
          {
            action: "forward",
            from: "news@example.com",
            reverse_alias: '"news at example.com" <ra+1@example.net>',
            reverse_alias_address: "ra+1@example.net",
            timestamp: T,
            to: alias.email,
          },
        ],
      });
    }
    if (action === "contacts") {
      return aliasContacts(alias, sent, body);
    }
    if (sent.method === "DELETE") {
      aliases.splice(aliases.indexOf(alias), 1);
      return ok({ deleted: true });
    }
    if (sent.method === "PATCH") {
      Object.assign(alias, body);
      return ok({ ok: true });
    }
    return ok(serialize(alias));
  };

  const oneContact = (id: number, action: string | undefined): Answer => {
    const known = contacts.find((one) => one.id === id);
    if (known === undefined) {
      return FORBIDDEN;
    }
    if (action === "toggle") {
      known.block_forward = !known.block_forward;
      return ok({ block_forward: known.block_forward });
    }
    contacts.splice(contacts.indexOf(known), 1);
    return ok({ deleted: true });
  };

  const listMailboxes = () =>
    ok({
      mailboxes: mailboxes.map((one) => ({
        ...one,
        creation_timestamp: T,
        default: one.id === defaultMailbox,
        nb_alias: aliases.filter((alias) => alias.mailbox_ids.includes(one.id))
          .length,
      })),
    });

  const newMailbox = (_sent: Sent, body: Body): Answer => {
    next += 1;
    const made = { email: body.email ?? "", id: next, verified: false };
    mailboxes.push(made);
    return ok({ ...made, default: false }, 201);
  };

  const mailbox = (sent: Sent, body: Body, id: number): Answer => {
    const known = mailboxes.find((one) => one.id === id);
    if (known === undefined) {
      return FORBIDDEN;
    }
    if (sent.method === "PUT") {
      defaultMailbox = body.default === true ? id : defaultMailbox;
      return ok({ updated: true });
    }
    if (id === defaultMailbox) {
      return refused("You cannot delete the default mailbox");
    }
    mailboxes.splice(mailboxes.indexOf(known), 1);
    return ok({ deleted: true });
  };

  const fixed = new Map<string, (sent: Sent, body: Body) => Answer>(
    Object.entries({
      "GET /api/custom_domains": () => ok({ custom_domains: [DOMAIN] }),
      "GET /api/notifications": () =>
        ok({
          more: false,
          notifications: [
            {
              created_at: "2 minutes ago",
              id: 1,
              message: "<p>Hi</p>",
              read: false,
              title: null,
            },
          ],
        }),
      "GET /api/setting": () => ok(settings),
      "GET /api/stats": () =>
        ok({
          nb_alias: aliases.length,
          nb_block: 0,
          nb_forward: 3,
          nb_reply: 1,
        }),
      "GET /api/user_info": () => ok(USER),
      "GET /api/v2/aliases": listAliases,
      "GET /api/v2/mailboxes": listMailboxes,
      "GET /api/v2/setting/domains": () =>
        ok([
          { domain: "example.net", is_custom: false },
          { domain: "example.org", is_custom: true },
        ]),
      "GET /api/v5/alias/options": (sent) => aliasOptions(sent.query?.hostname),
      "PATCH /api/setting": (_sent, body) => ok(Object.assign(settings, body)),
      "POST /api/alias/random/new": newAlias,
      "POST /api/mailboxes": newMailbox,
      "POST /api/notifications/1/read": () => ok({ done: true }),
      "GET /api/custom_domains/7/trash": () =>
        ok({ aliases: [{ alias: "old@example.org", deletion_timestamp: T }] }),
      "PATCH /api/custom_domains/7": (_sent, body) =>
        ok({ custom_domain: { ...DOMAIN, ...body } }),
      "POST /api/v2/aliases": listAliases,
      "POST /api/v3/alias/custom/new": newAlias,
    })
  );

  const answer = (sent: Sent): Answer => {
    const body = bodyOf(sent);
    const route = fixed.get(`${sent.method} ${sent.path}`);
    if (route !== undefined) {
      return route(sent, body);
    }
    // /api/<kind>/<id>/<action>
    const [kind, rawId, action] = sent.path.split("/").slice(2);
    const id = Number(rawId);
    if (kind === "aliases") {
      const alias = aliases.find((one) => one.id === id);
      return alias === undefined
        ? FORBIDDEN
        : oneAlias(alias, sent, body, action);
    }
    if (kind === "contacts") {
      return oneContact(id, action);
    }
    if (kind === "mailboxes") {
      return mailbox(sent, body, id);
    }
    return refused(`no route ${sent.method} ${sent.path}`, 404);
  };

  return { aliases, answer, contacts, make, serialize };
};
