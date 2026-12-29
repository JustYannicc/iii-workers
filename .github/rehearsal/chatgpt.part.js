// A made-up ChatGPT for two accounts. Every answer carries the limits as they
// were before the request, and says whether credits can be spent. With credits
// it goes on answering once a limit is empty, and spends them.
const control = () => JSON.parse(readFileSync(`${state}/control.json`, "utf8"));
const known = new Map();
const SESSION = 5 * 3600;
const WEEK = 7 * 86_400;
const accountOf = (slot, now) => {
  const file = `${state}/chatgpt-${slot}.json`;
  const account = known.get(slot) ?? JSON.parse(readFileSync(file, "utf8"));
  known.set(slot, account);
  if (account.sessionEnd !== null && now >= account.sessionEnd) {
    account.session = 0;
    account.sessionEnd = null;
    account.ended = (account.ended ?? 0) + 1;
    writeFileSync(file, JSON.stringify(account));
  }
  return account;
};
const percent = (used) => Math.min(100, Math.floor(used));
// An unused limit is dated a full period ahead of every answer.
const ends = (account, now) => ({
  session: account.sessionEnd ?? now + SESSION,
  week: account.weekEnd,
});

const usagePage = (slot, response) => {
  const now = Math.floor(Date.now() / 1000);
  const account = accountOf(slot, now);
  const { page, credits } = control();
  appendFileSync(`${state}/readings-${slot}`, "1");
  appendFileSync(`${state}/page-${page}-${slot}`, "1");
  if (page !== "answers") {
    response.writeHead(page === "refuses" ? 429 : 500).end();
    return;
  }
  const end = ends(account, now);
  const window = (used, seconds, at) => ({
    used_percent: percent(used),
    limit_window_seconds: seconds,
    reset_at: at,
  });
  const full = account.session >= 100 || account.week >= 100;
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      plan_type: "plus",
      rate_limit: {
        allowed: !full,
        limit_reached: full,
        primary_window: window(account.session, SESSION, end.session),
        secondary_window: window(account.week, WEEK, end.week),
      },
      credits: { has_credits: credits.includes(slot), unlimited: false, balance: "0" },
      spend_control: { reached: false, individual_limit: null },
      rate_limit_reached_type: full ? { type: "rate_limit_reached" } : null,
    })
  );
};

const answerModel = async (slot, response) => {
  const now = Math.floor(Date.now() / 1000);
  const account = accountOf(slot, now);
  const { credits, cost } = control();
  const note = (kind) => appendFileSync(`${state}/${kind}-${slot}`, "1");
  note("asked");
  const end = ends(account, now);
  const spends = credits.includes(slot);
  const headers = {
    "x-codex-active-limit": "premium",
    "x-codex-plan-type": "plus",
    "x-codex-primary-used-percent": String(percent(account.session)),
    "x-codex-primary-window-minutes": String(SESSION / 60),
    "x-codex-primary-reset-at": String(end.session),
    "x-codex-secondary-used-percent": String(percent(account.week)),
    "x-codex-secondary-window-minutes": String(WEEK / 60),
    "x-codex-secondary-reset-at": String(end.week),
    "x-codex-credits-has-credits": spends ? "True" : "False",
    "x-codex-credits-unlimited": "False",
    "x-codex-credits-balance": spends ? "5" : "0",
  };
  if (spends) {
    note("while-credits");
  }
  if (account.session >= 100 || account.week >= 100) {
    note("empty");
    if (!spends) {
      response.writeHead(429, { ...headers, "content-type": "application/json" });
      response.end(JSON.stringify({ error: { type: "usage_limit_reached", message: "made up", resets_at: end.session } }));
      return;
    }
    note("paid");
  }
  // The figures above are from before this request.
  account.sessionEnd = end.session;
  account.session += cost;
  account.week += cost / 10;
  writeFileSync(`${state}/chatgpt-${slot}.json`, JSON.stringify(account));
  await delay(300 + Math.random() * 2500);
  note("served");
  response.writeHead(200, { ...headers, "content-type": "text/event-stream" });
  response.end(
    'data: {"type":"response.completed","response":{"id":"resp","model":"gpt-5","status":"completed","output":[],"usage":{"input_tokens":3,"output_tokens":2,"total_tokens":5}}}\n\n'
  );
};

const answerChatGPT = (request, response, slot) => {
  if (request.headers.host !== host || !["a1", "a2"].includes(slot)) {
    response.writeHead(404).end();
  } else if (request.method === "GET" && request.url === "/backend-api/wham/usage") {
    usagePage(slot, response);
  } else if (request.method === "POST" && request.url === "/backend-api/codex/responses") {
    request.on("end", () => answerModel(slot, response));
    request.resume();
  } else {
    response.writeHead(404).end();
  }
};

