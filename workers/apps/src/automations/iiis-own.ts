// iii's own workers, as an automation sees them: which events it may not watch, and which calls it may
// not make because they could end in a chat with an agent.

/**
 * Workers whose events no automation may start from. They carry what passes between the person, their
 * agents, their screen and iii itself: every chat's messages, what is dictated, the pages a browser
 * opens, stored values, settings, held calls. iii gives an agent none of them, and an automation is
 * written by one. Times have a trigger of their own, and this worker's own event would start
 * automations from automations. A new worker of that kind belongs here.
 */
const CLOSED = new Set([
  "a2ui",
  "acp-client",
  "ade",
  "agent-guard",
  "approval",
  "approval-gate",
  "apps",
  "auth",
  "bridge",
  "browser",
  "canvas",
  "capture",
  "claude",
  "claude-code",
  "client-auth",
  "code-runner",
  "coder",
  "codex",
  "compose",
  "computer",
  "configuration",
  "connect",
  "context",
  "cron",
  "cursor",
  "database",
  "devin",
  "directory",
  "egress",
  "engine",
  "eval",
  "events",
  "fp",
  "gateway",
  "grok",
  "harness",
  "hermes",
  "http",
  "ide",
  "iii",
  "iii-cloud",
  "inbox",
  "ios-simulator",
  "judge",
  "lsp",
  "mcp",
  "mcp-client",
  "mcp-server",
  "memory",
  "mesh",
  "observability",
  "onepassword",
  "opencode",
  "pi",
  "provider",
  "publish",
  "queue",
  "quick-tunnel",
  "rbac-proxy",
  "router",
  "rules",
  "sandbox",
  "sandbox-code-runner",
  "secrets",
  "sentinel",
  "session",
  "shell",
  "state",
  "storage",
  "stream",
  "system",
  "tailscale",
  "tmux",
  "tunnel",
  "ui-runtime",
  "voice",
  "web-sessions",
  "workflow",
]);
/** iii's families of workers, such as judge-typesafe. */
const CLOSED_FAMILY = /^(?:judge|memory|provider)-/u;
/** What a worker of any kind hears of its own settings and secrets. */
const CLOSED_NAME =
  /::on[-_](?:config|configuration|options|secret|secrets|settings)(?:[-_]|$)/u;

/** One that carries what an agent's calls answered, and one that is only news of an account. */
const CLOSED_EVENTS = new Set(["github::on-called"]);
const OPEN_EVENTS = new Set(["connect::accounts::on-changed"]);

/** The id without the namespace a worker of another engine is written with: `laptop/shell::…`. */
const plain = (id: string): string => id.replace(/^[^:/]*\//u, "");
const workerOf = (id: string): string => plain(id).split("::")[0] ?? "";
const isIiisOwn = (worker: string): boolean =>
  CLOSED.has(worker) || CLOSED_FAMILY.test(worker);

export const isClosed = (event: string): boolean =>
  !OPEN_EVENTS.has(plain(event)) &&
  (CLOSED_EVENTS.has(plain(event)) ||
    isIiisOwn(workerOf(event)) ||
    CLOSED_NAME.test(event));

/**
 * What starts a chat with an agent, goes on with one or moves it to another agent, whatever it says of
 * itself. acp-client gives each of its agents a worker's name of its own, such as `acp-gemini::task`.
 */
const CHATS =
  /^harness::|^session::(?:create|ensure|fork|set-harness)$|::harness::|^acp-|::task$/u;
/**
 * Workers outside the list above whose calls or messages can start a chat with an agent, as a Slack
 * bridge answers what is written to it, or that run programs.
 */
const REACH_AGENTS = new Set([
  "control-plane",
  "home",
  "kanban",
  "openwiki",
  "sandbox-libkrun",
  "security-scan",
  "slack",
  "telegram-bot",
]);
/** `gh` with any arguments, which runs programs through its aliases and extensions. */
const RUN_PROGRAMS = new Set(["github::exec"]);
/** This worker, whose automations pass the same check, and two that only keep the person's data. */
const LEAD_NOWHERE = new Set(["apps", "database", "storage"]);

/** Whether it is made to start chats with agents or to go on with them. */
export const isOfChats = (id: string): boolean => CHATS.test(plain(id));

/**
 * Whether a call could end in a chat with an agent other than a chat step's: with a stranger's text in
 * it, and whatever powers that agent has. Most of iii's own workers can get there, since they run
 * programs, call other functions or keep what does. One that says it only reads, or whom it reaches,
 * is taken at its word, except where chats begin.
 */
export const leadsToAgents = (
  id: string,
  says: { readonly onlyReads?: boolean; readonly saysWhom?: boolean } = {}
): boolean => {
  if (isOfChats(id)) {
    return true;
  }
  const worker = workerOf(id);
  return (
    says.onlyReads !== true &&
    says.saysWhom !== true &&
    !LEAD_NOWHERE.has(worker) &&
    (REACH_AGENTS.has(worker) ||
      RUN_PROGRAMS.has(plain(id)) ||
      isIiisOwn(worker))
  );
};
