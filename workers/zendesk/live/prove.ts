// Proves the worker through a real engine, connect and a stand-in Zendesk with two subdomains,
// then removes what it made. Needs, against the engine in III_URL: connect and this worker
// running, and live/fake-zendesk.ts on the two ports, started with the same client secret.
//   FAKE_ZENDESK_CLIENT_SECRET=… III_DISABLE_TRACE_PAYLOADS=1 \
//     node --env-file-if-exists=.env workers/zendesk/live/prove.ts <port-a> <port-b>
// Each port is one Zendesk account's subdomain: connect is told the service lives at
// http://localhost:{site} instead of https://{site}.zendesk.com, the one plain-HTTP address it
// takes. A browser's part of the sign-in is played by calling connect's pages as the http worker
// would, and following the stand-in's redirect.
import { isDeepStrictEqual } from "node:util";

import { registerWorker } from "iii-sdk";

import { service } from "../src/service.ts";

const [a, b] = process.argv.slice(2);
const secret = process.env.FAKE_ZENDESK_CLIENT_SECRET ?? "";
if (a === undefined || b === undefined || secret === "") {
  console.error(
    "usage: FAKE_ZENDESK_CLIENT_SECRET=… prove.ts <port-a> <port-b>"
  );
  process.exit(2);
}

// The SDK reports its setup on stdout; this script's lines are the result.
const say = console.log.bind(console);
// What the SDK says goes to stderr, without the engine's address.
const engineAddress = process.env.III_URL ?? "";
const note = (...parts: unknown[]) => {
  const line = parts.map(String).join(" ");
  if (
    !line.startsWith("[OTel]") &&
    (engineAddress === "" || !line.includes(engineAddress))
  ) {
    process.stderr.write(`${line}\n`);
  }
};
console.debug = note;
console.info = note;
console.log = note;
console.warn = note;

const worker = registerWorker(undefined, {
  enableMetricsReporting: false,
  workerName: `zendesk-proof-${process.pid}`,
});
const call = async (id: string, payload: unknown): Promise<unknown> =>
  await worker.call<unknown, unknown>({
    function_id: id,
    payload,
    timeoutMs: 20_000,
  });
const attempt = async (id: string, payload: unknown) => {
  try {
    return { ok: await call(id, payload) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

/** The value at a dotted path, such as tickets.0.id; undefined where the path leads nowhere. */
const pick = (value: unknown, path: string): unknown => {
  let at = value;
  for (const key of path.split(".")) {
    at =
      typeof at === "object" && at !== null ? Reflect.get(at, key) : undefined;
  }
  return at;
};
const has = (value: unknown, path: string, expected: unknown) =>
  isDeepStrictEqual(pick(value, path), expected);
const includes = (value: unknown, path: string, item: unknown) => {
  const list = pick(value, path);
  return Array.isArray(list) && list.includes(item);
};

let failed = 0;
const check = (what: string, ok: boolean, detail: unknown = "") => {
  if (!ok) {
    failed += 1;
  }
  say(
    `${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` ${JSON.stringify(detail)}`}`
  );
};

const SECRET_NAME = "ZENDESK_PROOF_CLIENT_SECRET";
const accounts = [
  ["desk-a", a],
  ["desk-b", b],
] as const;
const loopback = "http://localhost:{site}";
const { api: _api, auth, ...rest } = service.service;
const standIn = {
  ...rest,
  api: { base_url: loopback },
  auth: {
    ...auth,
    authorization_endpoint: `${loopback}/oauth/authorizations/new`,
    issuer: loopback,
    token_endpoint: `${loopback}/oauth/tokens`,
  },
  site: { ...rest.site, example: a },
};

const textOf = (html: unknown) =>
  String(html)
    .replaceAll(/<(?<tag>style|script|head)[^>]*>[\s\S]*?<\/\k<tag>>/gu, " ")
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 240);

const signIn = async (account: string, site: string) => {
  const start = await call("connect::pages::start", {
    headers: { "sec-fetch-site": "same-origin" },
    query_params: { account, service: "zendesk", site },
  });
  const consentAt = pick(start, "headers.location");
  if (!has(start, "status_code", 302) || typeof consentAt !== "string") {
    return `start answered ${String(pick(start, "status_code"))}: ${textOf(pick(start, "body"))}`;
  }
  const consent = await fetch(consentAt, { redirect: "manual" });
  const back = new URL(consent.headers.get("location") ?? "about:blank");
  const done = await call("connect::pages::callback", {
    headers: {},
    query_params: Object.fromEntries(back.searchParams),
  });
  return has(done, "status_code", 200) ? undefined : textOf(pick(done, "body"));
};

// Connect keeps one operator client per service, bound to one site: it is set again for each
// subdomain just before that one signs in. An account whose site's client was replaced keeps
// working until its token must be renewed (the pull request's "Needs from Connect").
const connectAt = async (account: string, site: string) => {
  await call("connect::clients::set", {
    client_id: "proof-client",
    client_secret: `secret://${SECRET_NAME}`,
    service: "zendesk",
    site,
  });
  const refused = await signIn(account, site);
  check(
    `sign in ${account} at its own subdomain (${site})`,
    refused === undefined,
    refused
  );
};

// Two accounts, two subdomains: each is its own agent and sees its own ticket 7.
const ownDesk = async (account: string, site: string) => {
  const me = await call("zendesk::me::get", { account });
  const ticket = await call("zendesk::tickets::get", { account, id: 7 });
  check(
    `${account} is its own agent and reads its own ticket 7`,
    has(me, "email", `agent@${account}.example`) &&
      has(ticket, "link", `http://localhost:${site}/agent/tickets/7`),
    { me, ticket }
  );
};

const everyFunction = async () => {
  const deskA = { account: "desk-a" };
  const listed = await call("zendesk::tickets::list", deskA);
  check(
    "tickets::list",
    has(listed, "tickets.length", 2) && has(listed, "next", null),
    listed
  );
  const comments = await call("zendesk::comments::list", {
    ...deskA,
    ticket_id: 7,
  });
  check(
    "comments::list with a file",
    has(comments, "comments.0.attachments.0.id", 31),
    comments
  );
  const file = await call("zendesk::attachments::download", {
    ...deskA,
    id: 31,
  });
  check(
    "attachments::download",
    has(file, "base64", "iVBORw==") && has(file, "content_type", "image/png"),
    file
  );
  const found = await call("zendesk::search", { ...deskA, query: "printer" });
  check("search", has(found, "count", 2), found);
  const views = await call("zendesk::views::list", deskA);
  const queue = await call("zendesk::views::tickets", {
    ...deskA,
    id: pick(views, "views.0.id"),
  });
  // The stand-in's one view holds the open tickets: 7, not the pending 8.
  check("views::list and views::tickets", has(queue, "tickets.length", 1), {
    queue,
    views,
  });
  const user = await call("zendesk::users::get", { ...deskA, id: 901 });
  check("users::get", has(user, "email", "requester@example.com"), user);
  const fields = await call("zendesk::ticket-fields::list", deskA);
  check(
    "ticket-fields::list",
    has(fields, "fields.1.options.0.value", "gold"),
    fields
  );
  const upload = await call("zendesk::uploads::create", {
    ...deskA,
    base64: "aGVsbG8=",
    content_type: "text/plain",
    file_name: "log.txt",
  });
  check("uploads::create", has(upload, "attachment.size", 5), upload);
  const replied = await call("zendesk::comments::create", {
    ...deskA,
    body: "Looking into it.",
    public: false,
    status: "pending",
    ticket_id: 7,
    uploads: [pick(upload, "token")],
  });
  check(
    "comments::create: a note that sets pending",
    has(replied, "status", "pending"),
    replied
  );
  const stale = await attempt("zendesk::tickets::update", {
    ...deskA,
    id: 7,
    status: "open",
    updated_at: "2026-12-02T10:00:00Z",
  });
  check(
    "tickets::update refuses a stale change (409)",
    "error" in stale && stale.error.includes("409"),
    stale
  );
  const updated = await call("zendesk::tickets::update", {
    ...deskA,
    add_tags: ["vip"],
    id: 7,
  });
  check(
    "tickets::update adds a tag",
    includes(updated, "tags", "vip"),
    updated
  );
  const macros = await call("zendesk::macros::list", deskA);
  const applied = await call("zendesk::macros::apply", {
    ...deskA,
    id: pick(macros, "macros.0.id"),
    ticket_id: 7,
  });
  check(
    "macros::apply",
    has(applied, "status", "solved") && includes(applied, "tags", "thanked"),
    applied
  );
  const created = await call("zendesk::tickets::create", {
    ...deskA,
    body: "New one.",
    subject: "Scanner",
  });
  check("tickets::create", has(created, "subject", "Scanner"), created);
  const org = await call("zendesk::api::read", {
    ...deskA,
    path: "/api/v2/organizations/12.json",
  });
  check("api::read", has(org, "body.organization.id", 12), org);
  const written = await call("zendesk::api::write", {
    ...deskA,
    body: { ticket: { priority: "low" } },
    method: "PUT",
    path: "/api/v2/tickets/8.json",
  });
  check("api::write", has(written, "body.ticket.priority", "low"), written);
  const password = await attempt("zendesk::api::write", {
    ...deskA,
    body: { password: "never-sent" },
    method: "PUT",
    path: "/api/v2/users/42/password.json",
  });
  check(
    "api::write refuses to send a password",
    "error" in password && password.error.includes("NotOffered"),
    password
  );
  const tokens = await call("zendesk::api-tokens::list", deskA);
  check(
    "api-tokens::list shows no token value",
    has(tokens, "tokens.0.id", 4) &&
      !JSON.stringify(tokens).includes("never-shown"),
    tokens
  );
  const clients = await call("zendesk::oauth-clients::list", deskA);
  check(
    "oauth-clients::list shows no client secret",
    has(clients, "clients.0.identifier", "proof-client") &&
      !JSON.stringify(clients).includes(secret),
    clients
  );
  const signIns = await call("zendesk::oauth-tokens::list", {
    ...deskA,
    all: true,
  });
  check(
    "oauth-tokens::list shows no token",
    has(signIns, "tokens.0.id", 12) &&
      !JSON.stringify(signIns).includes("never-shown"),
    signIns
  );
  // Zendesk answers a delete with 204 and no body, which connect cannot read yet: shown as a gap.
  const dropped = await attempt("zendesk::api-tokens::delete", {
    ...deskA,
    id: 4,
  });
  if ("error" in dropped && dropped.error.includes("EmptyBody")) {
    say(
      "gap  api-tokens::delete: connect cannot read Zendesk's 204 with no body (Needs from Connect)"
    );
  } else {
    check("api-tokens::delete", has(dropped.ok, "removed", true), dropped);
  }
  const refused = await attempt("zendesk::reports::get", {
    ...deskA,
    dashboard: "Support",
  });
  check(
    "reports::get refuses with NotOffered and its route",
    "error" in refused &&
      refused.error.includes("NotOffered") &&
      refused.error.includes("browser"),
    refused
  );
};

// The second subdomain, after the first has done everything: its own data, untouched by the
// first's changes; then what connect's one client per service does to the first account.
const secondDesk = async () => {
  const other = await call("zendesk::tickets::get", {
    account: "desk-b",
    id: 7,
  });
  check(
    "desk-b's ticket 7 is untouched by desk-a's changes",
    has(other, "status", "open") && !includes(other, "tags", "vip"),
    other
  );
  const health = await call("connect::accounts::check", {
    account: "desk-b",
    service: "zendesk",
  });
  check(
    "connect's check of desk-b",
    has(health, "status", "connected"),
    health
  );
  // desk-a's client was replaced by desk-b's, so its next renewal goes without a client secret
  // and Zendesk refuses it: the gap the pull request names, shown rather than assumed.
  const first = await attempt("zendesk::me::get", { account: "desk-a" });
  say(
    `note desk-a after desk-b's client was set: ${"error" in first ? first.error.slice(0, 160) : "still works"}`
  );
};

// The entries of a list that are Zendesk's.
const zendeskIn = (list: unknown): unknown[] =>
  Array.isArray(list)
    ? list.filter(
        (entry: unknown) =>
          has(entry, "suite", "zendesk") || has(entry, "id", "zendesk")
      )
    : [];

// Refuses an engine where Zendesk is already set up: the proof replaces connect's Zendesk
// client and description while it runs.
const engineIsFree = async () => {
  const clients = await call("connect::clients::list", {});
  const services = await call("connect::services::list", {});
  const taken =
    zendeskIn(pick(clients, "clients")).some((entry) =>
      has(entry, "state", "set")
    ) ||
    zendeskIn(pick(services, "services")).some((entry) => {
      const held = pick(entry, "accounts");
      return Array.isArray(held) && held.length > 0;
    });
  if (taken) {
    say(
      "this engine already has a Zendesk client or accounts; the proof would replace them. Run it on an engine without."
    );
  }
  return !taken;
};

let free = false;
try {
  free = await engineIsFree();
  if (free) {
    // The running zendesk worker owns the id: the proof frees it before putting its stand-in
    // in, and frees it again before putting the real description back below.
    await call("connect::services::remove", { service: "zendesk" });
    await call("connect::services::register", standIn);
    await call("secrets::set", {
      consumers: ["connect"],
      name: SECRET_NAME,
      value: secret,
    });
    // One subdomain through everything, renewing its rotating token on every call when the
    // stand-in's tokens are short; then the second.
    await connectAt(...accounts[0]);
    if (failed === 0) {
      await ownDesk(...accounts[0]);
      await everyFunction();
      await connectAt(...accounts[1]);
    }
    if (failed === 0) {
      await ownDesk(...accounts[1]);
      await secondDesk();
    }
  }
} catch (error) {
  check(
    "the proof ran to its end",
    false,
    error instanceof Error ? error.message : String(error)
  );
} finally {
  if (free) {
    await Promise.all(
      accounts.map(
        async ([account]) =>
          await attempt("connect::accounts::remove", {
            account,
            service: "zendesk",
          })
      )
    );
    await attempt("secrets::delete", { name: SECRET_NAME });
    await attempt("state::delete", {
      key: "zendesk",
      scope: "connect.operator-clients",
    });
    // The running worker's own description goes back, so it keeps working after the proof. The
    // proof owns it until the zendesk worker registers it again, which it may once the proof
    // has stopped; connect offers it meanwhile because a worker named zendesk runs.
    await attempt("connect::services::remove", { service: "zendesk" });
    await attempt("connect::services::register", service.service);
    say(
      failed === 0
        ? "proved; the accounts, the client and the secret are removed, and the real description is back"
        : `${failed} failed; cleaned up`
    );
  }
  await worker.shutdown();
}
process.exitCode = free && failed === 0 ? 0 : 1;
