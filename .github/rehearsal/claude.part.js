// A made-up Claude for two accounts, as public reports describe the real one.
// Its usage page answers 30 questions an hour and then refuses for hours with
// "retry-after: 0". Every answer to a request carries the limits it used.
const signInHost = "platform.claude.com";
const control = () => JSON.parse(readFileSync(`${state}/control.json`, "utf8"));
const known = new Map();
const accountOf = (slot, now) => {
  const file = `${state}/claude-${slot}.json`;
  const account =
    known.get(slot) ?? JSON.parse(readFileSync(file, "utf8"));
  known.set(slot, account);
  if (account.sessionEnd !== null && now >= account.sessionEnd) {
    account.session = 0;
    account.sessionEnd = null;
    account.ended = (account.ended ?? 0) + 1;
  }
  return account;
};
const keep = (slot) =>
  writeFileSync(`${state}/claude-${slot}.json`, JSON.stringify(known.get(slot)));
const percent = (used) => Math.min(100, Math.floor(used));
const dated = (used, end) => ({
  utilization: percent(used),
  resets_at: end === null ? null : new Date(end).toISOString(),
});

const usagePage = (slot, response) => {
  const now = Date.now();
  const account = accountOf(slot, now);
  account.asked = [...(account.asked ?? []), now].filter((at) => now - at < 3_600_000);
  if (account.asked.length > 30) {
    account.refusedUntil = now + 5 * 3_600_000;
  }
  const refuses = control().refuse || now < (account.refusedUntil ?? 0);
  appendFileSync(`${state}/readings-${slot}`, "1");
  appendFileSync(`${state}/page-${refuses ? "refused" : "answered"}-${slot}`, "1");
  keep(slot);
  if (refuses) {
    response.writeHead(429, { "content-type": "application/json", "retry-after": "0" });
    response.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "made up" } }));
    return;
  }
  const { session, sessionEnd, week, weekEnd, fable } = account;
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      five_hour: dated(session, sessionEnd),
      seven_day: dated(week, weekEnd),
      seven_day_fable: dated(fable, weekEnd),
      extra_usage: { is_enabled: control().extra.includes(slot) },
    })
  );
};

const limitHeaders = (account, isFable, extra, empty) => {
  const one = (name, used, end) => ({
    [`anthropic-ratelimit-unified-${name}-utilization`]: String(percent(used) / 100),
    [`anthropic-ratelimit-unified-${name}-reset`]: String(Math.floor(end / 1000)),
    [`anthropic-ratelimit-unified-${name}-status`]: used >= 100 ? "rejected" : "allowed",
  });
  return {
    ...one("5h", account.session, account.sessionEnd),
    ...one("7d", account.week, account.weekEnd),
    ...(isFable && one("7d_oi", account.fable, account.weekEnd)),
    "anthropic-ratelimit-unified-status": empty && !extra ? "rejected" : "allowed",
    "anthropic-ratelimit-unified-overage-status": extra ? "allowed" : "rejected",
    ...(extra
      ? { "anthropic-ratelimit-unified-overage-in-use": String(empty) }
      : { "anthropic-ratelimit-unified-overage-disabled-reason": "org_level_disabled" }),
  };
};

const answerModel = async (slot, body, response) => {
  const now = Date.now();
  const account = accountOf(slot, now);
  const { model } = JSON.parse(body);
  const isFable = model.includes("fable");
  const { cost, extra: switchedOn } = control();
  const extra = switchedOn.includes(slot);
  const note = (kind) => appendFileSync(`${state}/${kind}-${slot}`, "1");
  note("asked");
  account.sessionEnd ??= Math.floor(now / 600_000) * 600_000 + 5 * 3_600_000;
  const empty = account.session >= 100 || account.week >= 100 || (isFable && account.fable >= 100);
  const headers = limitHeaders(account, isFable, extra, empty);
  if (empty) {
    note("empty");
    if (!extra) {
      keep(slot);
      response.writeHead(429, { ...headers, "content-type": "application/json", "retry-after": "600" });
      response.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "made up" } }));
      return;
    }
    note("paid");
  }
  // The figures above are from before this request.
  account.session += cost;
  account.week += cost / 10;
  account.fable += isFable ? cost / 5 : 0;
  keep(slot);
  await delay(300 + Math.random() * 2500);
  note("served");
  response.writeHead(200, { ...headers, "content-type": "text/event-stream" });
  for (const event of [
    { type: "message_start", message: { type: "message", id: "m", model, role: "assistant", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ab" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  ]) {
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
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
  appendFileSync(`${state}/renewed-${slot}`, "1");
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      access_token: `fixture-${slot}`,
      refresh_token: `fixture-${slot}`,
      expires_in: @LIFETIME@,
      ...person(slot),
    })
  );
};

const answerClaude = (request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", async () => {
    const body = Buffer.concat(chunks).toString();
    const path = request.url.split("?")[0];
    const slot = /^Bearer fixture-(a[12])$/u.exec(request.headers.authorization ?? "")?.[1];
    if (request.headers.host === signInHost) {
      if (request.method === "POST" && path === "/v1/oauth/token") {
        renew(body, response);
        return;
      }
    } else if (slot && request.method === "GET" && path === "/api/oauth/usage") {
      usagePage(slot, response);
      return;
    } else if (slot && request.method === "GET" && path.startsWith("/api/oauth/")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(person(slot)));
      return;
    } else if (slot && request.method === "POST" && path === "/v1/messages") {
      await answerModel(slot, body, response);
      return;
    }
    response.writeHead(404).end();
  });
};

