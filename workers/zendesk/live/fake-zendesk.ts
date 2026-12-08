// A stand-in Zendesk on this machine: two accounts ("subdomains") on two loopback ports, each with
// its own tickets, people and sign-ins, answering what the worker sends the way Zendesk's Support
// API and OAuth endpoints do (authorization code with PKCE, client secret in the body, refresh
// tokens that rotate). For proving the worker through a real engine and connect before any
// Zendesk is connected. A token is good only at the port that issued it.
//   FAKE_ZENDESK_CLIENT_SECRET=… node workers/zendesk/live/fake-zendesk.ts <port-a> <port-b> [--answer-200] [--short-tokens]
// Zendesk answers a token request with 201 Created; --answer-200 answers 200 instead, which is
// what connect accepts today (see "Proving it without a Zendesk" in the README).
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { buffer, text } from "node:stream/consumers";

const CLIENT_ID = "proof-client";
const CLIENT_SECRET = process.env.FAKE_ZENDESK_CLIENT_SECRET ?? "";
const ports = process.argv.slice(2).filter((arg) => /^\d+$/u.test(arg));
const tokenStatus = process.argv.includes("--answer-200") ? 200 : 201;
// --short-tokens: access tokens that last a minute, less than connect renews ahead of, so every
// call renews and the rotating refresh token is used again and again.
const expiresIn = process.argv.includes("--short-tokens") ? 60 : 1800;
if (ports.length === 0 || CLIENT_SECRET === "") {
  console.error(
    "usage: FAKE_ZENDESK_CLIENT_SECRET=… node fake-zendesk.ts <port> [<port>…] [--answer-200] [--short-tokens]"
  );
  process.exit(2);
}

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const record = (value: unknown): Json => (isJson(value) ? value : {});
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
const now = () => new Date().toISOString();
const token = () => randomBytes(18).toString("base64url");

const deskAt = (port: string, letter: string, subject: string) => {
  const origin = `http://localhost:${port}`;
  const ticket = (id: number, more: Json = {}): Json => ({
    assignee_id: null,
    collaborator_ids: [],
    created_at: "2026-12-01T09:00:00Z",
    custom_fields: [{ id: 55, value: "gold" }],
    description: `${subject}, since this morning.`,
    group_id: 360,
    id,
    organization_id: 12,
    priority: "high",
    requester_id: 901,
    status: "open",
    subject,
    tags: ["hardware"],
    type: "incident",
    updated_at: "2026-12-02T10:00:00Z",
    url: `${origin}/api/v2/tickets/${id}.json`,
    via: { channel: "email" },
    ...more,
  });
  const attachment = {
    content_type: "image/png",
    content_url: `${origin}/attachments/token/T0K${letter}/?name=jam.png`,
    file_name: "jam.png",
    id: 31,
    size: 4,
  };
  return {
    access: new Set<string>(),
    attachment,
    codes: new Map<string, string>(),
    comments: new Map<number, Json[]>([
      [
        7,
        [
          {
            attachments: [attachment],
            author_id: 901,
            body: `${subject}, since this morning.`,
            created_at: "2026-12-01T09:00:00Z",
            id: 1001,
            public: true,
          },
        ],
      ],
    ]),
    me: {
      created_at: "2025-01-01T00:00:00Z",
      email: `agent@desk-${letter}.example`,
      id: letter === "a" ? 42 : 43,
      name: `Agent ${letter.toUpperCase()}`,
      role: "agent",
    },
    origin,
    refresh: new Set<string>(),
    template: ticket,
    tickets: new Map<number, Json>([
      [7, ticket(7)],
      [8, ticket(8, { status: "pending", subject: `${subject} again` })],
    ]),
    uploads: 0,
  };
};
type Desk = ReturnType<typeof deskAt>;

/** What a route answers: a status and JSON, or bytes as they are. */
type Reply =
  | readonly [number, unknown]
  | { readonly bytes: Buffer; readonly type: string };
interface Asked {
  readonly at: Desk;
  readonly id: number;
  readonly req: IncomingMessage;
  readonly url: URL;
}

const bodyOf = async (req: IncomingMessage): Promise<Json> => {
  const raw = await text(req);
  if (raw === "") {
    return {};
  }
  if ((req.headers["content-type"] ?? "").includes("json")) {
    const parsed: unknown = JSON.parse(raw);
    return record(parsed);
  }
  return Object.fromEntries(new URLSearchParams(raw));
};

const NOT_FOUND = [
  404,
  { description: "Not found", error: "RecordNotFound" },
] as const;

const issue = (at: Desk): Reply => {
  const access = token();
  const refresh = token();
  at.access.add(access);
  at.refresh.add(refresh);
  return [
    tokenStatus,
    {
      access_token: access,
      expires_in: expiresIn,
      refresh_token: refresh,
      refresh_token_expires_in: 2_592_000,
      scope: "read write",
      token_type: "bearer",
    },
  ];
};

const authorize = ({ at, url }: Asked): Reply => {
  const q = url.searchParams;
  const redirect = q.get("redirect_uri") ?? "";
  if (
    q.get("client_id") !== CLIENT_ID ||
    q.get("response_type") !== "code" ||
    q.get("code_challenge_method") !== "S256" ||
    q.get("scope") !== "read write" ||
    redirect === ""
  ) {
    return [400, { error: "invalid_request" }];
  }
  const code = token();
  at.codes.set(code, q.get("code_challenge") ?? "");
  const back = new URL(redirect);
  back.searchParams.set("code", code);
  back.searchParams.set("state", q.get("state") ?? "");
  return [302, back.href];
};

const tokens = async ({ at, req }: Asked): Promise<Reply> => {
  const body = await bodyOf(req);
  if (body.client_id !== CLIENT_ID || body.client_secret !== CLIENT_SECRET) {
    return [401, { error: "invalid_client" }];
  }
  if (body.grant_type === "authorization_code") {
    const code = String(body.code);
    const challenge = at.codes.get(code);
    at.codes.delete(code);
    const verifier = createHash("sha256")
      .update(String(body.code_verifier))
      .digest("base64url");
    return challenge === verifier
      ? issue(at)
      : [400, { error: "invalid_grant" }];
  }
  // Each renewal ends the refresh token it used.
  if (body.grant_type === "refresh_token") {
    return at.refresh.delete(String(body.refresh_token))
      ? issue(at)
      : [400, { error: "invalid_grant" }];
  }
  return [400, { error: "unsupported_grant_type" }];
};

const createTicket = async ({ at, req }: Asked): Promise<Reply> => {
  const sent = await bodyOf(req);
  const asked = record(sent.ticket);
  const id = Math.max(...at.tickets.keys()) + 1;
  const made = at.template(id, {
    created_at: now(),
    status: asked.status ?? "new",
    subject: asked.subject,
    tags: strings(asked.tags),
    updated_at: now(),
  });
  at.tickets.set(id, made);
  at.comments.set(id, []);
  return [201, { ticket: made }];
};

const commentFrom = (at: Desk, id: number, said: Json): Json => {
  const html = typeof said.html_body === "string" ? said.html_body : "";
  return {
    attachments: [],
    author_id: at.me.id,
    body:
      typeof said.body === "string"
        ? said.body
        : html.replaceAll(/<[^>]+>/gu, ""),
    created_at: now(),
    id: 2000 + (at.comments.get(id)?.length ?? 0),
    public: said.public ?? true,
  };
};

const updateTicket = async ({ at, id, req }: Asked): Promise<Reply> => {
  const ticket = at.tickets.get(id);
  const sent = await bodyOf(req);
  const asked = record(sent.ticket);
  if (ticket === undefined) {
    return NOT_FOUND;
  }
  if (asked.safe_update === true && asked.updated_stamp !== ticket.updated_at) {
    return [
      409,
      { description: "Ticket was updated", error: "UpdateConflict" },
    ];
  }
  const {
    additional_tags: added,
    comment,
    remove_tags: removed,
    safe_update: _safe,
    updated_stamp: _stamp,
    ...fields
  } = asked;
  const tags = new Set([
    ...("tags" in fields ? strings(fields.tags) : strings(ticket.tags)),
    ...strings(added),
  ]);
  for (const tag of strings(removed)) {
    tags.delete(tag);
  }
  Object.assign(ticket, fields, { tags: [...tags], updated_at: now() });
  if (isJson(comment)) {
    at.comments.get(id)?.push(commentFrom(at, id, comment));
  }
  return [200, { ticket }];
};

const listComments = ({ at, id, url }: Asked): Reply => {
  const comments = [...(at.comments.get(id) ?? [])];
  if (url.searchParams.get("sort") === "-created_at") {
    comments.reverse();
  }
  return [200, { comments, meta: { after_cursor: null, has_more: false } }];
};

const applyMacro = ({ at, id }: Asked): Reply => {
  const ticket = at.tickets.get(id);
  return ticket === undefined
    ? NOT_FOUND
    : [
        200,
        {
          result: {
            comment: {
              body: "Thanks, this is fixed.",
              html_body: "<p>Thanks, this is fixed.</p>",
              public: true,
            },
            // As Zendesk's documented example: no updated_at in the ticket after the macro.
            ticket: {
              ...Object.fromEntries(
                Object.entries(ticket).filter(([key]) => key !== "updated_at")
              ),
              status: "solved",
              tags: [...strings(ticket.tags), "thanked"],
            },
          },
        },
      ];
};

const search = ({ at, url }: Asked): Reply => {
  const words = (url.searchParams.get("query") ?? "").toLowerCase();
  const results = [...at.tickets.values()]
    .filter((ticket) => String(ticket.subject).toLowerCase().includes(words))
    .map((ticket) => ({ ...ticket, result_type: "ticket" }));
  return [200, { count: results.length, next_page: null, results }];
};

const upload = async ({ at, req, url }: Asked): Promise<Reply> => {
  const bytes = await buffer(req);
  at.uploads += 1;
  const name = url.searchParams.get("filename") ?? "file";
  return [
    201,
    {
      upload: {
        attachment: {
          content_type: req.headers["content-type"],
          content_url: `${at.origin}/attachments/token/U${at.uploads}/?name=${name}`,
          file_name: name,
          id: 500 + at.uploads,
          size: bytes.length,
        },
        token: `upload-${at.uploads}`,
      },
    },
  ];
};

const fields = {
  next_page: null,
  ticket_fields: [
    {
      active: true,
      id: 1,
      removable: false,
      title: "Subject",
      type: "subject",
    },
    {
      active: true,
      custom_field_options: [{ id: 9, name: "Gold", value: "gold" }],
      id: 55,
      removable: true,
      title: "Plan",
      type: "tagger",
    },
  ],
};

type Route = (asked: Asked) => Reply | Promise<Reply>;
const ok =
  (answer: (at: Desk) => unknown): Route =>
  ({ at }) => [200, answer(at)];
const oneTicket: Route = ({ at, id }) => {
  const ticket = at.tickets.get(id);
  return ticket === undefined ? NOT_FOUND : [200, { ticket }];
};

// Signing in needs no token; everything else does.
const OPEN: readonly (readonly [string, RegExp, Route])[] = [
  ["GET", /^\/oauth\/authorizations\/new$/u, authorize],
  ["POST", /^\/oauth\/tokens$/u, tokens],
];
const API: readonly (readonly [string, RegExp, Route])[] = [
  ["GET", /^\/api\/v2\/users\/me\.json$/u, ok((at) => ({ user: at.me }))],
  [
    "GET",
    /^\/api\/v2\/users\/901\.json$/u,
    ok(() => ({
      user: {
        created_at: "2025-02-01T00:00:00Z",
        email: "requester@example.com",
        id: 901,
        name: "Requester",
        role: "end-user",
      },
    })),
  ],
  [
    "GET",
    /^\/api\/v2\/tickets\.json$/u,
    ok((at) => ({
      meta: { after_cursor: null, has_more: false },
      tickets: [...at.tickets.values()],
    })),
  ],
  ["GET", /^\/api\/v2\/tickets\/\d+\.json$/u, oneTicket],
  ["POST", /^\/api\/v2\/tickets\.json$/u, createTicket],
  ["PUT", /^\/api\/v2\/tickets\/\d+\.json$/u, updateTicket],
  ["GET", /^\/api\/v2\/tickets\/\d+\/comments\.json$/u, listComments],
  ["GET", /^\/api\/v2\/tickets\/\d+\/macros\/3\/apply\.json$/u, applyMacro],
  ["GET", /^\/api\/v2\/search\.json$/u, search],
  [
    "GET",
    /^\/api\/v2\/views\/active\.json$/u,
    ok(() => ({
      next_page: null,
      views: [{ id: 50, restriction: null, title: "Open tickets" }],
    })),
  ],
  [
    "GET",
    /^\/api\/v2\/views\/50\/tickets\.json$/u,
    ok((at) => ({
      meta: { after_cursor: null, has_more: false },
      tickets: [...at.tickets.values()].filter(
        (ticket) => ticket.status === "open"
      ),
    })),
  ],
  ["GET", /^\/api\/v2\/ticket_fields\.json$/u, ok(() => fields)],
  [
    "GET",
    /^\/api\/v2\/macros\/active\.json$/u,
    ok(() => ({
      macros: [
        { description: "Solve and thank", id: 3, title: "Close and thank" },
      ],
      next_page: null,
    })),
  ],
  [
    "GET",
    /^\/api\/v2\/attachments\/31\.json$/u,
    ok((at) => ({ attachment: at.attachment })),
  ],
  [
    "GET",
    /^\/attachments\/token\/T0K[ab]\/$/u,
    () => ({
      bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      type: "application/octet-stream",
    }),
  ],
  ["POST", /^\/api\/v2\/uploads\.json$/u, upload],
  [
    "GET",
    /^\/api\/v2\/api_tokens\.json$/u,
    ok(() => ({
      api_tokens: [
        {
          active: true,
          created_at: "2026-01-01T00:00:00Z",
          description: "Reporting",
          id: 4,
          visible_token: "…never-shown",
        },
      ],
    })),
  ],
  [
    "PUT",
    /^\/api\/v2\/api_tokens\/4\.json$/u,
    ok(() => ({
      api_token: { active: false, description: "Reporting", id: 4 },
    })),
  ],
  ["DELETE", /^\/api\/v2\/api_tokens\/4\.json$/u, () => [204, null]],
  [
    "GET",
    /^\/api\/v2\/oauth\/clients\.json$/u,
    ok((at) => ({
      clients: [
        {
          created_at: "2026-01-01T00:00:00Z",
          id: 9,
          identifier: CLIENT_ID,
          name: "Agents",
          redirect_uri: [`${at.origin}/connect/callback`],
          secret: CLIENT_SECRET,
        },
      ],
    })),
  ],
  [
    "GET",
    /^\/api\/v2\/oauth\/tokens\.json$/u,
    ok((at) => ({
      tokens: [
        {
          client_id: 9,
          created_at: "2026-01-01T00:00:00Z",
          id: 12,
          refresh_token: "never-shown",
          scopes: ["read", "write"],
          token: "0123456789",
          used_at: null,
          user_id: at.me.id,
        },
      ],
    })),
  ],
  ["DELETE", /^\/api\/v2\/oauth\/tokens\/12\.json$/u, () => [204, null]],
  [
    "GET",
    /^\/api\/v2\/organizations\/12\.json$/u,
    ok((at) => ({
      organization: { id: 12, name: `Customer of ${at.me.name}` },
    })),
  ],
];

const routeOf = (
  table: readonly (readonly [string, RegExp, Route])[],
  method: string,
  path: string
) =>
  table.find(([verb, pattern]) => verb === method && pattern.test(path))?.[2];

const answer = async (
  at: Desk,
  req: IncomingMessage,
  url: URL
): Promise<Reply> => {
  const method = req.method ?? "GET";
  const asked = {
    at,
    id: Number(url.pathname.split("/")[4]?.replace(/\.json$/u, "")),
    req,
    url,
  };
  const open = routeOf(OPEN, method, url.pathname);
  if (open !== undefined) {
    return await open(asked);
  }
  const bearer = (req.headers.authorization ?? "").replace(/^Bearer /u, "");
  if (!at.access.has(bearer)) {
    return [401, { error: "Couldn't authenticate you" }];
  }
  const route = routeOf(API, method, url.pathname);
  return route === undefined ? NOT_FOUND : await route(asked);
};

const write = (res: ServerResponse, reply: Reply) => {
  if ("bytes" in reply) {
    res.writeHead(200, { "content-type": reply.type });
    res.end(reply.bytes);
    return;
  }
  const [status, body] = reply;
  if (status === 302 && typeof body === "string") {
    res.writeHead(302, { location: body });
    res.end();
    return;
  }
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};

const subjects = ["Printer jam", "Login loop"];
for (const [index, port] of ports.entries()) {
  const at = deskAt(
    port,
    index === 0 ? "a" : "b",
    subjects[index % 2] ?? "Ticket"
  );
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", at.origin);
    console.log(`:${port} ${req.method} ${url.pathname}`);
    try {
      write(res, await answer(at, req, url));
    } catch (error) {
      write(res, [500, { error: String(error) }]);
    }
  };
  // localhost is either address, depending on the resolver: both, and nothing beyond this machine.
  for (const host of ["127.0.0.1", "::1"]) {
    createServer((req, res) => {
      void handle(req, res);
    }).listen(Number(port), host);
  }
}
console.log(
  `fake Zendesk on ${ports.join(", ")}; token answers ${tokenStatus}`
);
