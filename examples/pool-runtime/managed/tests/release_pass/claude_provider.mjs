// One made-up Claude for every job of this family, and a small made-up ChatGPT
// for the account that stays when the Claude accounts are taken out.
//
// `claude.json` in the state folder says what is true now, and it is read again
// for every answer. A new `round` of an account sets its figures anew, the other
// words count at once. As public reports describe the real one, the usage page
// answers 30 questions an hour and then refuses for hours with
// "retry-after: 0", and every answer to a request carries the limits it used,
// with figures from before that request. No lookup and no outbound connection.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as httpsServer } from "node:https";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const state = process.env.MADE_UP_STATE ?? "/run/pool/state";
const claudeHost = "api.anthropic.com";
const signInHost = "platform.claude.com";
const chatHost = "chatgpt.com";
const hourMs = 3_600_000;

const said = () => JSON.parse(readFileSync(`${state}/claude.json`, "utf8"));
const note = (kind, slot) => appendFileSync(`${state}/${kind}-${slot}`, "1");
const known = new Map();

// The figures outlive a restart of the pool, as the real ones do.
const stored = (slot) => {
  try {
    return JSON.parse(readFileSync(`${state}/figures-${slot}.json`, "utf8"));
  } catch {
    return undefined;
  }
};

const figuresOf = (slot, words, now) => {
  const told = words.accounts[slot];
  let own = known.get(slot) ?? stored(slot);
  if (own?.round !== told.round) {
    const { session, sessionEnd, week, weekEnd, fable } = told;
    own = { ...own, session, sessionEnd, week, weekEnd, fable };
    own.round = told.round;
  }
  if (own.hour !== words.page.hour) {
    own.hour = words.page.hour;
    own.asked = [];
    own.refusedUntil = 0;
  }
  if (own.sessionEnd !== null && now >= own.sessionEnd) {
    own.session = 0;
    own.sessionEnd = null;
    own.ended = (own.ended ?? 0) + 1;
  }
  known.set(slot, own);
  return own;
};
const keep = (slot) =>
  writeFileSync(
    `${state}/figures-${slot}.json`,
    JSON.stringify(known.get(slot))
  );

const percent = (used) => Math.min(100, Math.floor(used));

// One and the same end, written the ways public answers wrote it.
const ways = [
  [0, (at) => at.toISOString().replace(".000Z", "Z")],
  [700, (at) => at.toISOString().replace("Z", "123+00:00")],
  [-1000, (at) => at.toISOString().replace(".000Z", "+00:00")],
  [-300, (at) => at.toISOString().replace("Z", "456+00:00")],
  [1000, (at) => at.toISOString().replace(".000Z", "Z")],
];
let answers = 0;
const written = (end, moves, place) => {
  if (end === null) {
    return null;
  }
  const [by, write] = moves ? ways[(answers + place) % ways.length] : ways[0];
  return write(new Date(end + by));
};

// A plan without a common week gives null for it and lists its other weeks.
const pageOf = (own, told) => {
  answers += 1;
  const limit = (used, end, place) => ({
    utilization: percent(used),
    resets_at: written(end, told.moves, place),
  });
  const five = limit(own.session, own.sessionEnd, 0);
  const seven = own.week === null ? null : limit(own.week, own.weekEnd, 1);
  const fable = own.fable === null ? null : limit(own.fable, own.weekEnd, 2);
  const row = (kind, { resets_at, utilization }, scope = null) => ({
    kind,
    percent: utilization,
    resets_at,
    scope,
  });
  return {
    five_hour: five,
    seven_day: seven,
    ...(told.seat
      ? {
          limits: [
            row("session", five),
            ...(seven ? [row("weekly_all", seven)] : []),
            ...(fable
              ? [
                  row("weekly_scoped", fable, {
                    model: { display_name: "Fable" },
                  }),
                ]
              : []),
          ],
        }
      : fable && { seven_day_fable: fable }),
    extra_usage: { is_enabled: told.extra },
    ...told.fields,
  };
};

const usagePage = (slot, response) => {
  const now = Date.now();
  const words = said();
  const own = figuresOf(slot, words, now);
  own.asked = [...(own.asked ?? []), now].filter((at) => now - at < hourMs);
  if (own.asked.length > words.page.perHour) {
    own.refusedUntil = now + 5 * hourMs;
  }
  const refuses = words.page.refuse || now < (own.refusedUntil ?? 0);
  note("readings", slot);
  note(refuses ? "page-refused" : "page-answered", slot);
  keep(slot);
  if (refuses) {
    response.writeHead(429, {
      "content-type": "application/json",
      "retry-after": "0",
    });
    response.end(refusal);
    return;
  }
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(pageOf(own, words.accounts[slot])));
};

const refusal = JSON.stringify({
  type: "error",
  error: { type: "rate_limit_error", message: "made up" },
});

const isFable = (model) => model.includes("fable");

// Which limit keeps this model out, and when that ends.
const emptyFor = (own, model) => {
  if (own.session >= 100) {
    return ["five_hour", own.sessionEnd];
  }
  if (own.week !== null && own.week >= 100) {
    return ["seven_day", own.weekEnd];
  }
  return isFable(model) && own.fable !== null && own.fable >= 100
    ? ["seven_day_overage_included", own.weekEnd]
    : undefined;
};

const limitHeaders = (own, told, model, empty) => {
  const prefix = "anthropic-ratelimit-unified";
  // The same end can lie a second off here too.
  const by = told.moves ? (answers % 3) - 1 : 0;
  const one = (name, used, end) => ({
    [`${prefix}-${name}-utilization`]: String(percent(used) / 100),
    [`${prefix}-${name}-reset`]: String(Math.floor(end / 1000) + by),
    [`${prefix}-${name}-status`]: used >= 100 ? "rejected" : "allowed",
  });
  return {
    ...one("5h", own.session, own.sessionEnd),
    // Nobody has seen this one from a plan without a common week.
    ...(own.week !== null && one("7d", own.week, own.weekEnd)),
    ...(isFable(model) &&
      own.fable !== null &&
      one("7d_oi", own.fable, own.weekEnd)),
    [`${prefix}-status`]: empty && !told.extra ? "rejected" : "allowed",
    ...(empty && !told.extra && { [`${prefix}-representative-claim`]: empty[0] }),
    [`${prefix}-overage-status`]: told.extra ? "allowed" : "rejected",
    ...(told.extra
      ? { [`${prefix}-overage-in-use`]: String(Boolean(empty)) }
      : { [`${prefix}-overage-disabled-reason`]: "org_level_disabled" }),
  };
};

const messages = (model, middle) => [
  {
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
  },
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  },
  ...Array.from({ length: middle }, () => ({
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "ab" },
  })),
  { type: "content_block_stop", index: 0 },
  {
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 2 },
  },
  { type: "message_stop" },
];

let running = 0;
let most = 0;
const answerModel = async (slot, body, response) => {
  const now = Date.now();
  const words = said();
  const told = words.accounts[slot];
  const own = figuresOf(slot, words, now);
  const { model } = JSON.parse(body);
  note("asked", slot);
  if (isFable(model)) {
    note("fable", slot);
  }
  own.sessionEnd ??= Math.floor(now / 600_000) * 600_000 + 5 * hourMs;
  const { refuse } = told;
  const refused =
    refuse && (refuse.family === null || model.includes(refuse.family));
  const empty = emptyFor(own, model);
  const headers = limitHeaders(own, told, model, empty);
  const deny = (more, wait) => {
    keep(slot);
    const all = {
      ...headers,
      ...more,
      "content-type": "application/json",
      "retry-after": wait === null ? null : String(wait),
    };
    // A null takes a header away.
    response.writeHead(
      429,
      Object.fromEntries(
        Object.entries(all).filter(([, value]) => value !== null)
      )
    );
    response.end(refusal);
  };
  if (refused) {
    // The provider knows more than its page shows.
    note("refused", slot);
    deny(refuse.headers, refuse.after);
    return;
  }
  if (empty) {
    note("empty", slot);
    if (!told.extra) {
      deny({}, Math.max(1, Math.ceil((empty[1] - now) / 1000)));
      return;
    }
    note("paid", slot);
  }
  own.session += words.cost;
  own.week = own.week === null ? null : own.week + words.cost / 10;
  if (isFable(model) && own.fable !== null) {
    own.fable += words.cost / 5;
  }
  running += 1;
  most = Math.max(most, running);
  writeFileSync(`${state}/most-at-once`, String(most));
  keep(slot);
  const [least, longest] = isFable(model) ? words.holdFable : words.hold;
  const hold = least + Math.random() * (longest - least);
  // The head comes first, the text follows until the answer is done.
  const steps = Math.max(1, Math.ceil(hold / 5000));
  await delay(Math.min(300, hold));
  response.writeHead(200, { ...headers, "content-type": "text/event-stream" });
  for (const event of messages(model, steps)) {
    if (event.type === "content_block_delta") {
      await delay(Math.max(0, hold - 300) / steps);
    }
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  running -= 1;
  note("served", slot);
  response.end();
};

const uuid = (kind, slot) => `00000000-0000-4000-8000-0000000${kind}${slot}`;
const person = (slot) => ({
  account: { uuid: uuid("000", slot) },
  organization: { uuid: uuid("001", slot) },
});

const renew = (body, response) => {
  const slot = /fixture-(a[12])/u.exec(body)?.[1];
  if (!slot) {
    response.writeHead(400).end();
    return;
  }
  note("renewed", slot);
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      access_token: `fixture-${slot}`,
      refresh_token: `fixture-${slot}`,
      expires_in: said().lifetime,
      ...person(slot),
    })
  );
};

const answerChat = (request, path, response) => {
  if (request.headers["chatgpt-account-id"] !== "c1") {
    response.writeHead(404).end();
  } else if (
    request.method === "POST" &&
    path === "/backend-api/codex/responses"
  ) {
    note("asked", "c1");
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      'data: {"type":"response.completed","response":{"id":"resp","model":"gpt-5","status":"completed","output":[],"usage":{"input_tokens":3,"output_tokens":2,"total_tokens":5}}}\n\n'
    );
    note("served", "c1");
  } else if (request.method === "GET" && path === "/backend-api/wham/usage") {
    note("readings", "c1");
    const { chat } = said();
    const window = (seconds, end) => ({
      used_percent: 10,
      limit_window_seconds: seconds,
      reset_at: Math.floor(end / 1000),
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        rate_limit: {
          primary_window: window(18_000, chat.sessionEnd),
          secondary_window: window(604_800, chat.weekEnd),
        },
      })
    );
  } else {
    response.writeHead(404).end();
  }
};

const answer = async (request, body, response) => {
  const { host } = request.headers;
  const [path] = request.url.split("?");
  if (host === chatHost) {
    answerChat(request, path, response);
    return;
  }
  if (host === signInHost) {
    if (request.method === "POST" && path === "/v1/oauth/token") {
      renew(body, response);
      return;
    }
    response.writeHead(404).end();
    return;
  }
  const slot = /^Bearer fixture-(a[12])$/u.exec(
    request.headers.authorization ?? ""
  )?.[1];
  if (!slot || host !== claudeHost) {
    response.writeHead(404).end();
  } else if (request.method === "GET" && path === "/api/oauth/usage") {
    usagePage(slot, response);
  } else if (request.method === "GET" && path.startsWith("/api/oauth/")) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(person(slot)));
  } else if (request.method === "POST" && path === "/v1/messages") {
    await answerModel(slot, body, response);
  } else {
    response.writeHead(404).end();
  }
};

const socksTo = (name) =>
  Buffer.concat([
    Buffer.from([5, 1, 0, 3, name.length]),
    Buffer.from(name),
    Buffer.from([1, 187]),
  ]);
const places = [claudeHost, signInHost, chatHost].map(socksTo);

export function serveUsage(port) {
  const provider = httpsServer(
    {
      cert: readFileSync(`${state}/usage.crt`),
      key: readFileSync(`${state}/usage.key`),
    },
    (request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", async () => {
        try {
          await answer(request, Buffer.concat(chunks).toString(), response);
        } catch (error) {
          // This file's own fault, never the pool's. The jobs look for it.
          appendFileSync(`${state}/made-up-fault`, `${error?.name}\n`);
          response.destroy();
        }
      });
    }
  );
  return createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(150_000, () => socket.destroy());
    const greeting = Buffer.from([5, 1, 0]);
    let greeted = false;
    function accept() {
      const bytes = greeted ? socket.read() : socket.read(greeting.length);
      if (!bytes) {
        return;
      }
      if (!greeted) {
        if (!bytes.equals(greeting)) {
          socket.destroy();
          return;
        }
        greeted = true;
        socket.write(Buffer.from([5, 0]));
        return;
      }
      if (!places.some((place) => bytes.equals(place))) {
        socket.destroy();
        return;
      }
      socket.off("readable", accept);
      socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      provider.emit("connection", socket);
    }
    socket.on("readable", accept);
  }).listen(port, "127.0.0.1");
}
