// What iii ships, as the check needs it. docs/iii-way.md has the whole map.
/**
 * Namespaces iii's stock workers own (iii-hq/workers, December 2026; the model and judgment
 * providers' through `provider` and `judge`). A function of ours under one of them would stand in
 * for a stock function: other workers would have to call ours instead of iii's. docs/iii-way.md
 * says which stock worker to use or plug into instead. A worker of ours named `provider-<x>` or
 * `judge-<x>` owns its own name's namespace and a provider its `provider::<x>::` (below); the name
 * rule (`STOCK` in templates.ts) keeps iii's own names, and `STOCK_ROUTER_IDS` their router ids.
 */
export const STOCK_NAMESPACES: ReadonlySet<string> = new Set([
  "a2ui",
  "acp-client",
  "ade",
  "approval",
  "approval-gate",
  "bridge",
  "browser",
  "canvas",
  "claude",
  "claude-code",
  "code-runner",
  "coder",
  "codex",
  "computer",
  "context",
  "context-manager",
  "control-plane",
  "cron",
  "cursor",
  "database",
  "devin",
  "directory",
  "document",
  "email",
  "eval",
  "fp",
  "fs",
  "gantry",
  "github",
  "grok",
  "harness",
  "hermes",
  "http",
  "ide",
  "iii-cloud",
  "iii-directory",
  "image",
  "image-resize",
  "image_resize",
  "ios-simulator",
  "judge",
  "kanban",
  "learn-iii",
  "llm-router",
  "lsp",
  "mcp",
  "mcp-client",
  "mcp-server",
  "memory",
  "memory-consolidate",
  "mesh",
  "onboarding",
  "opencode",
  "opengantry",
  "openwiki",
  "pdf",
  "pi",
  "provider",
  "pubsub",
  "queue",
  "rbac-proxy",
  "router",
  "sandbox",
  "sandbox-code-runner",
  "sandbox-libkrun",
  "secrets",
  "security-scan",
  "sentinel",
  "session",
  "session-manager",
  "shell",
  "slack",
  "state",
  "storage",
  "stories",
  "system",
  "tailscale",
  "telegram-bot",
  "tmux",
  "tunnel",
  "voice",
  "vscode",
  "web",
  "whatsapp",
  "workflow",
  "worktree",
]);

/**
 * A stock layer's own function that one worker of this repository serves as that layer's backend,
 * by id: the one worker that may register it. Stock workers ask for it by this id and nothing
 * serves it otherwise (`auth::get_token`, which email, tailscale and the model providers ask for
 * a sign-in: a door to a credential, whose worker decides who gets one).
 */
export const SLOTS = new Map<string, string>([
  ["auth::get_token", "connect"],
  // apps runs saved automations in the agent harness as the model of their conversations: a
  // provider behind llm-router that asks no model, so its calls meet the rules an agent's meet.
  ["provider::apps::on_router_ready", "apps"],
  ["provider::apps::stream", "apps"],
]);

// llm-router calls a model provider under the id it declared, `provider::<id>::…`, by the router's
// own names (`stream`, `refresh_models`, `speak`, `on_router_ready`, …), snake_case among them.
// A worker of this repository named `provider-<id>` is such a provider: that namespace is its own,
// beside its name, under which iii-effect adds its hooks (`provider-<id>::on-config-change`).
const ROUTER_PROVIDER = /^provider-(?<id>[a-z0-9]+(?:-[a-z0-9]+)*)$/u;

/**
 * Router ids a stock worker serves without a `provider-<id>` worker of that name: iii-directory's
 * `provider::minilm::embed` and the `cursor` worker's `provider::cursor::stream` and the rest. A
 * worker of ours named for one would take over iii's own functions.
 */
export const STOCK_ROUTER_IDS: ReadonlySet<string> = new Set([
  "cursor",
  "minilm",
]);

/** What iii's own workers call on a worker that a setting of theirs names, by the end of its id. */
const STOCK_CALLS =
  /::(?:browser::launch|secrets::(?:delete|get|put)|web::fetch)$/u;
/** What llm-router calls on a provider: `provider::<id>::speak`, and no deeper name. */
const ROUTER_CALLS = /^provider::[^:]+::[^:]+$/u;

/**
 * Whether a worker of iii's own calls this function of ours, by an id it knows: a slot, a model
 * provider's, or a backend's that a stock worker's setting names. What it sends changes with iii's
 * releases, not with ours.
 */
export const isCalledByStock = (id: string) =>
  SLOTS.has(id) || ROUTER_CALLS.test(id) || STOCK_CALLS.test(id);

/** `provider::<id>` for a worker named `provider-<id>`, the prefix llm-router calls it by. */
export const routerPrefix = (name: string): string | undefined => {
  const id = ROUTER_PROVIDER.exec(name)?.groups?.id;
  return id === undefined || STOCK_ROUTER_IDS.has(id)
    ? undefined
    : `provider::${id}`;
};

/** What a worker's own function ids start with: its name, and a router provider's prefix. */
export const ownPrefixes = (name: string): string[] => {
  const routed = routerPrefix(name);
  return routed === undefined ? [name] : [name, routed];
};

/** The worker a function id belongs to: `provider::<id>::…` is `provider-<id>`'s, any other its first segment's. */
export const ownerOf = (id: string): string => {
  const [first = "", second = ""] = id.split("::");
  return first === "provider" && second !== "" ? `provider-${second}` : first;
};

/** Whether `id` is under one of the worker's own prefixes. */
export const isOwnId = (name: string, id: string): boolean =>
  ownPrefixes(name).some((prefix) => id.startsWith(`${prefix}::`));
