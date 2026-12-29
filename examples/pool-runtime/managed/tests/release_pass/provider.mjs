// Made-up Claude and Codex on loopback, behind the pool's own route. They know fourteen accounts by their
// tokens, renew a sign-in once per refresh token, and stream an answer for as long as the test wants it.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createServer as httpsServer } from "node:https";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const state = process.env.MADE_UP_PROVIDER ?? "/run/pool/state/provider";
const hosts = [
  "chatgpt.com",
  "auth.openai.com",
  "api.anthropic.com",
  "platform.claude.com",
];
const ACCESS = /^Bearer made-up-access\.(?<slot>(?:claude|codex)-[a-z])\.(?<n>\d+)$/u;
const REFRESH = /^made-up-refresh\.(?<slot>(?:claude|codex)-[a-z])\.(?<n>\d+)$/u;
const CODE = /^made-up-code-(?<slot>(?:claude|codex)-[a-z])$/u;
const hour = 3600;
const week = 168 * hour;
const began = Math.floor(Date.now() / 1000);

// One line per call: when, what, which account. Never a token.
const note = (what, slot, more = {}) => {
  appendFileSync(
    `${state}/events`,
    `${JSON.stringify({ at: Date.now(), what, slot, ...more })}\n`
  );
};
const settings = () => {
  try {
    return JSON.parse(readFileSync(`${state}/settings.json`, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      return {};
    }
    throw error;
  }
};
export const organization = "00000000-0000-4000-8000-0000000000ff";
export const subjectOf = (slot) =>
  slot.startsWith("claude")
    ? `00000000-0000-4000-8000-0000000000${slot.charCodeAt(slot.length - 1).toString(16)}`
    : `made-up-${slot}`;

const text = async (request) => {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
};
const json = (response, status, body) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

let issued = began;
const newest = new Map();
const grant = (response, slot) => {
  issued += 1;
  newest.set(slot, issued);
  const claims = Buffer.from(
    JSON.stringify({
      "https://api.openai.com/auth": { chatgpt_account_id: subjectOf(slot) },
    })
  ).toString("base64url");
  json(response, 200, {
    access_token: `made-up-access.${slot}.${issued}`,
    refresh_token: `made-up-refresh.${slot}.${issued}`,
    expires_in: settings().expires?.[slot] ?? 8 * hour,
    token_type: "Bearer",
    ...(slot.startsWith("codex")
      ? { id_token: `e30.${claims}.made-up` }
      : {
          account: { uuid: subjectOf(slot) },
          organization: { uuid: organization, name: "Made up" },
        }),
  });
};
const token = async (request, response) => {
  const raw = await text(request);
  const asked = raw.startsWith("{")
    ? JSON.parse(raw)
    : Object.fromEntries(new URLSearchParams(raw));
  if (asked.grant_type === "authorization_code") {
    const slot = CODE.exec(asked.code ?? "")?.groups.slot;
    note("exchange", slot ?? "unknown");
    if (slot === undefined || !asked.code_verifier) {
      json(response, 400, { error: "invalid_grant" });
      return;
    }
    grant(response, slot);
    return;
  }
  const { slot, n } = REFRESH.exec(asked.refresh_token ?? "")?.groups ?? {};
  // Each refresh token works once. A second use would sign the account out at a real provider.
  const last = newest.get(slot);
  if (slot === undefined || (last !== undefined && Number(n) !== last)) {
    note("reused", slot ?? "unknown");
    json(response, 400, { error: "invalid_grant" });
    return;
  }
  note("renewal", slot);
  // Between the pool's two writes of a renewal: the new sign-in is out, and the store stops answering writes.
  const write = settings().storeWritesAfterRenewal?.[slot];
  if (write) {
    const behaviour = `${state}/../store/behaviour.json`;
    writeFileSync(`${behaviour}.provider`, JSON.stringify({ write }));
    renameSync(`${behaviour}.provider`, behaviour);
    note("store", slot, { write });
  }
  grant(response, slot);
};

const usage = (response, slot) => {
  note("usage", slot);
  if (slot.startsWith("codex")) {
    const window = (seconds) => ({
      used_percent: 10,
      limit_window_seconds: seconds,
      reset_at: began + seconds,
    });
    json(response, 200, {
      rate_limit: {
        primary_window: window(5 * hour),
        secondary_window: window(week),
      },
    });
    return;
  }
  const limit = (seconds) => ({
    utilization: 10,
    resets_at: new Date((began + seconds) * 1000).toISOString(),
  });
  json(response, 200, {
    five_hour: limit(5 * hour),
    seven_day: limit(week),
    seven_day_opus: limit(week),
    seven_day_sonnet: limit(week),
    seven_day_oauth_apps: limit(week),
    seven_day_cowork: limit(week),
    extra_usage: { is_enabled: false },
  });
};
// What each of Claude's answers says of the two limits every request uses: the page's own figures, from before this request.
const told = () => ({
  ...Object.fromEntries(
    [
      ["5h", 5 * hour],
      ["7d", week],
    ].flatMap(([name, seconds]) =>
      Object.entries({
        utilization: "0.1",
        reset: String(began + seconds),
        status: "allowed",
      }).map(([field, value]) => [
        `anthropic-ratelimit-unified-${name}-${field}`,
        value,
      ])
    )
  ),
  "anthropic-ratelimit-unified-status": "allowed",
  "anthropic-ratelimit-unified-overage-status": "rejected",
  "anthropic-ratelimit-unified-overage-disabled-reason": "org_level_disabled",
});

// A request that says `stay-<name>` is answered until the file `end/<name>` or `end/all` appears, one that says
// `last-<seconds>` for so long.
const untilTold = async (response, name, frame) => {
  if (name.startsWith("last")) {
    const end = Date.now() + Number(name.slice(4)) * 1000;
    while (!response.destroyed && Date.now() < end) {
      frame();
      await delay(1000);
    }
    return;
  }
  mkdirSync(`${state}/end`, { recursive: true });
  while (
    !response.destroyed &&
    !existsSync(`${state}/end/${name}`) &&
    !existsSync(`${state}/end/all`)
  ) {
    frame();
    await delay(1000);
  }
};
const turn = async (request, response, slot) => {
  const raw = await text(request);
  const { model } = JSON.parse(raw);
  const stay = /(?:stay|last)-(?<name>[a-z0-9]+)/u.exec(raw)?.groups.name;
  note("turn", slot, { model, ...(stay && { stay }) });
  response.writeHead(200, {
    ...(slot.startsWith("claude") && told()),
    "content-type": "text/event-stream",
  });
  response.on("close", () => {
    if (!response.writableFinished) {
      note("cut", slot, stay && { stay });
    }
  });
  if (slot.startsWith("codex")) {
    const send = (event) =>
      response.write(`data: ${JSON.stringify(event)}\n\n`);
    const part = { output_index: 0, content_index: 0, item_id: "m" };
    if (stay) {
      send({
        type: "response.created",
        response: { id: "resp", created_at: 1, model, status: "in_progress", output: [] },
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
      await untilTold(response, stay, () => {
        send({ type: "response.output_text.delta", ...part, delta: "a" });
      });
    }
    send({
      type: "response.completed",
      response: {
        id: "resp",
        model,
        status: "completed",
        output: [],
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      },
    });
    response.end();
    return;
  }
  const send = (event) =>
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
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
  const delta = () => {
    send({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "a" },
    });
  };
  delta();
  if (stay) {
    await untilTold(response, stay, delta);
  }
  send({ type: "content_block_stop", index: 0 });
  send({
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 2 },
  });
  send({ type: "message_stop" });
  response.end();
};

const answer = async (request, response) => {
  const path = request.url.split("?")[0];
  const at = `${request.method} ${request.headers.host}${path}`;
  if (
    at === "POST auth.openai.com/oauth/token" ||
    at === "POST platform.claude.com/v1/oauth/token"
  ) {
    await token(request, response);
    return;
  }
  const slot = ACCESS.exec(request.headers.authorization ?? "")?.groups.slot;
  if (slot === undefined) {
    note("unknown", "unknown", { path });
    response.writeHead(401).end();
    return;
  }
  if (
    at === "GET chatgpt.com/backend-api/wham/usage" ||
    at === "GET api.anthropic.com/api/oauth/usage"
  ) {
    usage(response, slot);
    return;
  }
  if (
    at === "POST chatgpt.com/backend-api/codex/responses" ||
    at === "POST api.anthropic.com/v1/messages"
  ) {
    await turn(request, response, slot);
    return;
  }
  note("unknown", slot, { path });
  response.writeHead(404).end();
};

const target = (name) =>
  Buffer.concat([
    Buffer.from([5, 1, 0, 3, name.length]),
    Buffer.from(name),
    Buffer.from([1, 187]),
  ]);
export function serveUsage(port) {
  mkdirSync(state, { recursive: true });
  const server = httpsServer(
    {
      cert: readFileSync("/run/pool/state/usage.crt"),
      key: readFileSync("/run/pool/state/usage.key"),
    },
    (request, response) => {
      answer(request, response).catch(() => {
        note("failed", "unknown");
        response.destroy();
      });
    }
  );
  const hello = Buffer.from([5, 1, 0]);
  createServer((socket) => {
    socket.on("error", () => socket.destroy());
    let greeted = false;
    const accept = () => {
      const bytes = greeted ? socket.read() : socket.read(hello.length);
      if (!bytes) {
        return;
      }
      if (!greeted) {
        if (!bytes.equals(hello)) {
          socket.destroy();
          return;
        }
        greeted = true;
        socket.write(Buffer.from([5, 0]));
        return;
      }
      if (!hosts.some((name) => bytes.equals(target(name)))) {
        note("unknown", "unknown", { path: "host" });
        socket.destroy();
        return;
      }
      socket.off("readable", accept);
      socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      server.emit("connection", socket);
    };
    socket.on("readable", accept);
  }).listen(port, "127.0.0.1");
}
