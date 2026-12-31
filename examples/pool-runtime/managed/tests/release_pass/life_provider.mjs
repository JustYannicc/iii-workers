// Made-up Claude and Codex behind the stand-in route: sign-in, renewal, limits and answers for any
// number of accounts. No DNS lookup and no outbound connection. Switches are files in <state>/life:
//   due-<slot>       the next sign-in or renewal gives a lifetime whose half ends at this second. Used once
//   life-<slot>      seconds a sign-in lasts otherwise. Ten days without it
//   exchange-<slot>  what the next exchange does, used once:
//                    slow <s> · error · refuse · lose · late <s> · lose-commit · refuse-commit · unread-commit · hold-commit
//   spread           this release renews each account a fixed share of an eighth later. due-<slot> allows for it
//   revoked-<slot>   the provider has signed the account out
//   plan-<slot>      other limits than slots.json names
//   spent-<slot>     names of limits that are used up. The pool asks Claude's page only every 25 to 35 minutes, so a change
//                    reaches it with Claude's next answer to a request, or at a start
//   slow-<model>     seconds an answer runs
// events.jsonl says what was asked, with slot, number and time. Never a token, a code or a text.
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as httpsServer } from "node:https";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const state = process.env.LIFE_STATE ?? "/run/pool/state";
const life = `${state}/life`;
const slots = JSON.parse(readFileSync(`${life}/slots.json`, "utf8"));
const HOSTS = [
  "chatgpt.com",
  "auth.openai.com",
  "platform.claude.com",
  "api.anthropic.com",
];
const digest = (text) => createHash("sha256").update(text).digest("hex");
const read = (name) =>
  existsSync(`${life}/${name}`)
    ? readFileSync(`${life}/${name}`, "utf8").trim()
    : "";
const once = (name) => {
  const text = read(name);
  if (text) unlinkSync(`${life}/${name}`);
  return text;
};
const note = (event) =>
  appendFileSync(
    `${life}/events.jsonl`,
    `${JSON.stringify({ at: Date.now(), ...event })}\n`
  );

// Digests only. {slot: {n, refresh, used: [...], access: {digest: expires}}}
const grants = () => JSON.parse(readFileSync(`${life}/grants.json`, "utf8"));
const keep = (all) => {
  writeFileSync(`${life}/grants.json.new`, JSON.stringify(all), {
    mode: 0o600,
  });
  renameSync(`${life}/grants.json.new`, `${life}/grants.json`);
};
// The proxy's own share per account: FNV-1a over the name (examples/cliproxy/renewals.go).
const spread = (name) => {
  if (!read("spread")) return 1;
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(name))
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return 1 + (hash % 1024) / 1024 / 8;
};
// The moment due-<slot> names comes after half the lifetime less that share.
const issue = (all, slot) => {
  const own = all[slot.slot];
  const now = Date.now();
  const due = Number(once(`due-${slot.slot}`)) * 1000;
  const seconds =
    due > now
      ? Math.ceil((2 * (due - now)) / 1000 / spread(slot.slot))
      : Number(read(`life-${slot.slot}`) || 864_000);
  own.n += 1;
  if (own.refresh) own.used.push(own.refresh);
  const text = (kind) =>
    `mu-${kind}-${slot.slot}-${own.n}-${randomBytes(18).toString("hex")}`;
  const access = text("access");
  const refresh = text("refresh");
  own.refresh = digest(refresh);
  own.access[digest(access)] = now + seconds * 1000;
  keep(all);
  return { access, refresh, seconds, n: own.n };
};

/** Who asks. An access of before the last renewal still works until its own end, as at a provider. */
const asker = (request) => {
  const mark = digest(
    (request.headers.authorization ?? "").replace(/^Bearer /u, "")
  );
  for (const [name, own] of Object.entries(grants())) {
    const ends = own.access[mark];
    if (ends === undefined) continue;
    const slot = slots.find((row) => row.slot === name);
    const stale = Date.now() >= ends;
    if (stale) note({ kind: "expired-access", slot: name });
    return stale || read(`revoked-${name}`) ? undefined : slot;
  }
  note({ kind: "unknown-access" });
  return undefined;
};

const json = (response, status, value, headers = {}) => {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(value));
};
const refused = (response) =>
  json(response, 400, {
    error: "invalid_grant",
    error_description: "Refresh token not found or invalid",
  });
const identity = (slot) => ({
  account: { uuid: slot.subject, email: "made-up@example.org" },
  organization: { uuid: slot.organization, name: "Made up" },
});

const running = new Map();
const exchange = async (request, response, provider, text) => {
  const asked =
    provider === "codex"
      ? Object.fromEntries(new URLSearchParams(text))
      : JSON.parse(text);
  const all = grants();
  let slot;
  if (asked.grant_type === "refresh_token") {
    const mark = digest(asked.refresh_token);
    const [name, own] =
      Object.entries(all).find(
        ([, row]) => row.refresh === mark || row.used.includes(mark)
      ) ?? [];
    slot = slots.find((row) => row.slot === name);
    if (!slot || slot.provider !== provider) {
      note({ kind: "unknown-refresh" });
      refused(response);
      return;
    }
    if (own.refresh !== mark) {
      note({ kind: "reused-refresh", slot: name });
      refused(response);
      return;
    }
  } else {
    // The browser puts the account it approves and the challenge into the code. A wrong verifier fails.
    const [, name, challenge] =
      /^mu-code-([a-z0-9]+)-([\w-]{43})$/u.exec(asked.code) ?? [];
    slot = slots.find((row) => row.slot === name);
    const proof = createHash("sha256")
      .update(asked.code_verifier ?? "")
      .digest("base64url");
    if (
      asked.grant_type !== "authorization_code" ||
      slot?.provider !== provider ||
      proof !== challenge
    ) {
      note({ kind: "bad-code" });
      refused(response);
      return;
    }
    if (existsSync(`${life}/revoked-${name}`))
      unlinkSync(`${life}/revoked-${name}`);
  }
  const name = slot.slot;
  const other = running.get(name) ?? 0;
  running.set(name, other + 1);
  const kind = asked.grant_type === "refresh_token" ? "renewal" : "sign-in";
  const [what = "", seconds] = once(`exchange-${name}`).split(" ");
  note({ kind, slot: name, step: "start", overlap: other > 0, what });
  try {
    if (read(`revoked-${name}`) || what === "refuse") {
      note({ kind, slot: name, step: "end", result: "refused" });
      refused(response);
      return;
    }
    if (what === "error") {
      note({ kind, slot: name, step: "end", result: "error" });
      json(response, 503, { error: "temporarily_unavailable" });
      return;
    }
    // From here on the provider has replaced the sign-in, whatever arrives at the pool.
    const fresh = issue(all, slot);
    if (what === "lose-commit")
      writeFileSync(`${state}/hold-readback`, `pool.${name}`);
    if (what === "refuse-commit")
      writeFileSync(`${state}/refuse-puts`, `pool.${name}`, { mode: 0o600 });
    if (what === "hold-commit")
      writeFileSync(`${state}/hold-put`, `pool.${name}`, { mode: 0o600 });
    if (what === "unread-commit")
      writeFileSync(`${state}/arm-unread`, `pool.${name}`, { mode: 0o600 });
    if (what === "slow" || what === "late") await delay(Number(seconds) * 1000);
    if (what === "lose") {
      note({ kind, slot: name, step: "end", result: "lost", n: fresh.n });
      request.socket.destroy();
      return;
    }
    const claims = Buffer.from(
      JSON.stringify({
        "https://api.openai.com/auth": { chatgpt_account_id: slot.subject },
      })
    ).toString("base64url");
    json(response, 200, {
      access_token: fresh.access,
      refresh_token: fresh.refresh,
      token_type: "Bearer",
      expires_in: fresh.seconds,
      ...(provider === "codex"
        ? { id_token: `e30.${claims}.made-up` }
        : identity(slot)),
    });
    note({
      kind,
      slot: name,
      step: "end",
      result: response.destroyed ? "gone" : "sent",
      n: fresh.n,
      seconds: fresh.seconds,
    });
  } finally {
    running.set(name, running.get(name) - 1);
  }
};

// The start of every limit stays the same across restarts of the pool.
const epoch = () => {
  if (!existsSync(`${life}/epoch`))
    writeFileSync(`${life}/epoch`, String(Math.floor(Date.now() / 1000)));
  return Number(read("epoch"));
};
export const PLANS = {
  "codex-session": ["session", "week"],
  "codex-week": ["week"],
  "claude-session": ["five_hour", "seven_day"],
  "claude-families": [
    "five_hour",
    "seven_day",
    "seven_day_opus",
    "seven_day_sonnet",
  ],
  "claude-fable": [
    "five_hour",
    "seven_day",
    "seven_day_opus",
    "seven_day_sonnet",
    "seven_day_fable",
  ],
  "claude-week": ["seven_day", "seven_day_opus", "seven_day_sonnet"],
};
const NAMES = [
  "session",
  "week",
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_fable",
];
/** Different for every account and limit, so that a mix-up shows. */
export const used = (index, name) => 3 + index * 7 + NAMES.indexOf(name);
const limits = (slot) => {
  const plan = PLANS[read(`plan-${slot.slot}`) || slot.plan];
  const spent = read(`spent-${slot.slot}`).split(" ");
  const start = epoch() + slots.indexOf(slot) * 60;
  return Object.fromEntries(
    plan.map((name) => {
      const period = ["session", "five_hour"].includes(name) ? 18_000 : 604_800;
      return [
        name,
        {
          period,
          reset: start + period - 600,
          used: spent.includes(name) ? 100 : used(slots.indexOf(slot), name),
        },
      ];
    })
  );
};
const usage = (slot) => {
  const all = limits(slot);
  if (slot.provider === "codex") {
    const window = (row) =>
      row
        ? {
            used_percent: row.used,
            limit_window_seconds: row.period,
            reset_at: row.reset,
          }
        : null;
    return {
      rate_limit: {
        primary_window: window(all.session),
        secondary_window: window(all.week),
      },
    };
  }
  const window = (row) =>
    row
      ? {
          utilization: row.used,
          resets_at: new Date(row.reset * 1000).toISOString(),
        }
      : null;
  return {
    ...Object.fromEntries(
      ["five_hour", ...Object.keys(all)].map((name) => [
        name,
        window(all[name]),
      ])
    ),
    extra_usage: { is_enabled: false },
  };
};

// What each of Claude's answers says about the limits it used, as public reports describe it: the figures from before
// this request, the same ones the page shows. The weeks of Opus and Sonnet have no header that anybody has seen. A
// refusal names them as its claim. A plan without a limit says nothing about it.
export const told = (slot, model) => {
  const all = limits(slot);
  const family = ["opus", "sonnet", "fable"].find((name) =>
    model.includes(name)
  );
  const binds = ["five_hour", "seven_day", `seven_day_${family}`].filter(
    (name) => all[name]
  );
  const empty = binds.find((name) => all[name].used >= 100);
  const headers = {
    "anthropic-ratelimit-unified-status": empty ? "rejected" : "allowed",
    "anthropic-ratelimit-unified-overage-status": "rejected",
    "anthropic-ratelimit-unified-overage-disabled-reason":
      "org_level_disabled",
  };
  for (const [name, window] of [
    ["five_hour", "5h"],
    ["seven_day", "7d"],
    ["seven_day_fable", "7d_oi"],
  ]) {
    if (binds.includes(name)) {
      const prefix = `anthropic-ratelimit-unified-${window}`;
      headers[`${prefix}-utilization`] = String(all[name].used / 100);
      headers[`${prefix}-reset`] = String(all[name].reset);
      headers[`${prefix}-status`] =
        all[name].used >= 100 ? "rejected" : "allowed";
    }
  }
  if (empty) {
    headers["anthropic-ratelimit-unified-representative-claim"] =
      empty === "seven_day_fable" ? "seven_day_overage_included" : empty;
    headers["anthropic-ratelimit-unified-reset"] = String(all[empty].reset);
  }
  return { empty, headers };
};

// The test's own marker in the text, and the caller's request id. Nothing else of a request is noted.
const marks = (request, path, text) => ({
  path,
  mark: text.match(/mark-[0-9a-f]{32}/gu)?.at(-1),
  id: ["x-request-id", "x-client-request-id"]
    .map((name) => request.headers[name])
    .find((id) => /^[\w-]{1,80}$/u.test(id ?? "")),
});
const answer = async (response, slot, model, from) => {
  const seconds = Number(read(`slow-${model}`) || 0);
  const claude = slot.provider === "claude";
  const { empty, headers } = claude ? told(slot, model) : {};
  if (empty) {
    // Refused before it began, so it is no turn.
    note({ kind: "limit-turn", slot: slot.slot, limit: empty, model, ...from });
    json(
      response,
      429,
      {
        type: "error",
        error: { type: "rate_limit_error", message: "made up" },
      },
      { ...headers, "retry-after": "600" }
    );
    return;
  }
  note({ kind: "turn", slot: slot.slot, step: "start", model, ...from });
  response.writeHead(200, {
    ...headers,
    "content-type": "text/event-stream",
  });
  const send = (value) =>
    response.write(
      `${claude ? `event: ${value.type}\n` : ""}data: ${JSON.stringify(value)}\n\n`
    );
  const part = { output_index: 0, content_index: 0, item_id: "m" };
  const done = {
    id: "resp",
    created_at: 1,
    model,
    output: [
      {
        type: "message",
        role: "assistant",
        id: "m",
        status: "completed",
        content: [{ type: "output_text", text: "ab", annotations: [] }],
      },
    ],
  };
  if (claude) {
    send({
      type: "message_start",
      message: {
        type: "message",
        id: "m",
        model,
        role: "assistant",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 3,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    });
    send({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    });
  } else {
    send({
      type: "response.created",
      response: { ...done, status: "in_progress", output: [] },
    });
    send({
      type: "response.output_item.added",
      output_index: 0,
      item: { type: "message", role: "assistant", id: "m", content: [] },
    });
    send({
      type: "response.content_part.added",
      ...part,
      part: { type: "output_text", text: "" },
    });
  }
  const piece = () =>
    send(
      claude
        ? {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "a" },
          }
        : { type: "response.output_text.delta", ...part, delta: "a" }
    );
  piece();
  for (let i = 0; i < seconds && !response.destroyed; i += 1) {
    await delay(1000);
    piece();
  }
  if (response.destroyed) {
    note({ kind: "turn", slot: slot.slot, step: "cut", model, ...from });
    return;
  }
  if (claude) {
    send({ type: "content_block_stop", index: 0 });
    send({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 },
    });
    send({ type: "message_stop" });
  } else {
    send({
      type: "response.completed",
      response: {
        ...done,
        status: "completed",
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      },
    });
  }
  response.end();
  note({ kind: "turn", slot: slot.slot, step: "end", model, ...from });
};

const handle = async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString();
  const { host } = request.headers;
  const path = request.url.split("?")[0];
  const route = `${request.method} ${host}${path}`;
  if (route === "POST auth.openai.com/oauth/token")
    return await exchange(request, response, "codex", text);
  if (route === "POST platform.claude.com/v1/oauth/token")
    return await exchange(request, response, "claude", text);
  const known = {
    "GET chatgpt.com/backend-api/wham/usage": "codex",
    "POST chatgpt.com/backend-api/codex/responses": "codex",
    "GET api.anthropic.com/api/oauth/usage": "claude",
    "GET api.anthropic.com/api/oauth/profile": "claude",
    "GET api.anthropic.com/api/oauth/claude_cli/roles": "claude",
    "POST api.anthropic.com/v1/messages": "claude",
  }[route];
  if (!known) {
    note({ kind: "unknown-request" });
    return json(response, 404, {});
  }
  const slot = asker(request);
  if (
    slot?.provider !== known ||
    (known === "codex" &&
      request.headers["chatgpt-account-id"] !== slot.subject)
  ) {
    // Refused before it began, so it is no turn. A good sign-in with another account's id is a fault of the pool.
    if (path.endsWith("/responses") || path.endsWith("/messages"))
      note({
        kind: slot ? "wrong-account" : "refused-turn",
        slot: slot?.slot,
        ...marks(request, path, text),
      });
    return json(response, 401, { error: { type: "authentication_error" } });
  }
  if (path.endsWith("/usage")) {
    note({ kind: "usage", slot: slot.slot });
    return json(response, 200, usage(slot));
  }
  if (path.endsWith("/profile")) return json(response, 200, identity(slot));
  if (path.endsWith("/roles")) return json(response, 200, {});
  return await answer(
    response,
    slot,
    JSON.parse(text).model,
    marks(request, path, text)
  );
};

/** Ends SOCKS5 and TLS for exactly the four providers' names. */
export const serveUsage = (port) => {
  const web = httpsServer(
    {
      cert: readFileSync(`${state}/usage.crt`),
      key: readFileSync(`${state}/usage.key`),
    },
    (request, response) => {
      handle(request, response).catch(() => {
        note({ kind: "failed-request" });
        response.destroy();
      });
    }
  );
  return createServer((socket) => {
    socket.on("error", () => socket.destroy());
    // Read by hand: TLS takes the socket over right after the last byte of the greeting.
    let greeted = false;
    const accept = () => {
      const bytes = greeted ? socket.read() : socket.read(3);
      if (!bytes) return;
      if (!greeted) {
        if (!bytes.equals(Buffer.from([5, 1, 0]))) {
          socket.destroy();
          return;
        }
        greeted = true;
        socket.write(Buffer.from([5, 0]));
        return;
      }
      const name = HOSTS.find((known) =>
        bytes.equals(
          Buffer.concat([
            Buffer.from([5, 1, 0, 3, known.length]),
            Buffer.from(known),
            Buffer.from([1, 187]),
          ])
        )
      );
      if (!name) {
        note({ kind: "unknown-host" });
        socket.destroy();
        return;
      }
      socket.off("readable", accept);
      socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      web.emit("connection", socket);
    };
    socket.on("readable", accept);
  }).listen(port, "127.0.0.1");
};
