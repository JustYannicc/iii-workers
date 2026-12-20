// Names a new worker may not take. Registry names are global and the first publisher keeps one,
// and an engine runs one worker per name, so a worker named like one of iii's own cannot be
// published and cannot run beside it.

/**
 * Bare nouns left free for layers: a worker that is one vendor's product is `<vendor>-<product>`
 * (`google-drive`, `google-calendar`), and a product with a brand of its own keeps it (`gmail`,
 * `jira`, `spotify`). A layer over many vendors may take one of these words; a service may not.
 */
export const LAYER_NOUNS: readonly string[] = [
  "accounts",
  "analytics",
  "boards",
  "calendar",
  "chat",
  "contacts",
  "docs",
  "files",
  "forms",
  "issues",
  "mail",
  "maps",
  "meetings",
  "messages",
  "music",
  "notes",
  "payments",
  "people",
  "photos",
  "search",
  "sheets",
  "slides",
  "tasks",
  "tickets",
  "todos",
  "videos",
  "weather",
  "wiki",
];

/** The workers `pnpm new-worker` and `pnpm new-service` copy. Never published; no copy keeps their names. */
export const TEMPLATES: readonly string[] = ["greeter", "sample-service"];

/**
 * iii's own workers: every manifest in github.com/iii-hq/workers, and those iii publishes from
 * elsewhere. `isPublished` also asks the registry, which knows newer ones.
 */
export const STOCK: readonly string[] = [
  "a2ui",
  "acp",
  "acp-client",
  "ade",
  "approval-gate",
  "bridge",
  "browser",
  "canvas",
  "claude-code",
  "code-runner",
  "codex",
  "compose-ui",
  "computer",
  "configuration",
  "context-manager",
  "control-plane",
  "cron",
  "cursor",
  "database",
  "devin",
  "document",
  "email",
  "eval",
  "fp",
  "github",
  "grok",
  "harness",
  "harness-e2e",
  "hello-node",
  "hello-python",
  "hermes",
  "http",
  "ide",
  "iii-cloud",
  "iii-directory",
  "iii-observability",
  "iii-sandbox",
  "iii-worker-manager",
  "image-resize",
  "ios-simulator",
  "judge",
  "judge-clef",
  "judge-decider",
  "judge-laya",
  "judge-openai",
  "judge-semif",
  "judge-typesafe",
  "kanban",
  "llm-router",
  "lsp",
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
  "provider-anthropic",
  "provider-antigravity",
  "provider-claude-code",
  "provider-command-code",
  "provider-deepseek",
  "provider-elevenlabs",
  "provider-gemini",
  "provider-github-copilot",
  "provider-kimi",
  "provider-llamacpp",
  // No stock worker has these names, but cursor serves provider::cursor::… and iii-directory
  // provider::minilm::embed.
  "provider-cursor",
  "provider-minilm",
  "provider-openai",
  "provider-openai-codex",
  "provider-opencode-go",
  "provider-openrouter",
  "provider-sarvam",
  "provider-xai",
  "provider-zai",
  "pubsub",
  "queue",
  "rbac-proxy",
  "sandbox-code-runner",
  "sandbox-libkrun",
  "secrets",
  "security-scan",
  "sentinel",
  "session-manager",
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
];

/**
 * Whether the registry has a public worker of this name: its page answers 200. Undefined when
 * the registry could not be asked (offline), which the caller reports without stopping.
 */
export const isPublished = async (
  name: string
): Promise<boolean | undefined> => {
  try {
    const response = await fetch(`https://iii.dev/registry/workers/${name}`, {
      method: "HEAD",
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 404) {
      return false;
    }
    return response.ok ? true : undefined;
  } catch {
    return undefined;
  }
};
