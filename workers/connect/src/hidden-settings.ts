// ADE distinguishes the instance id from the family a form registers for. Its asset manifest
// lists scripts, not the registrations a browser actually made. A page alone proves nothing.
interface ConfigurationList {
  readonly configurations: readonly {
    readonly id: string;
    readonly metadata?: { readonly ui_form?: string | null } | null;
  }[];
}

interface UiManifest {
  readonly disabled?: boolean;
  readonly assets: readonly {
    readonly kind: string;
    readonly path: string;
  }[];
  readonly workers?: readonly {
    readonly worker: string;
    readonly enabled: boolean;
  }[];
}

export interface HiddenSettings {
  readonly worker: string;
  readonly form: "missing" | "not_confirmed";
}

// ADE 1.14, ade/ui/config-form.tsx. These workers do not need a script of their own.
const bundled = new Set([
  "console",
  "a2ui",
  "acp-client",
  "approval-gate",
  "bridge",
  "canvas",
  "claude-code",
  "codex",
  "computer",
  "cursor",
  "devin",
  "document",
  "editor",
  "email",
  "fp",
  "github",
  "grok",
  "harness",
  "http",
  "memory",
  "memory-consolidate",
  "opencode",
  "openwiki",
  "pdf",
  "pi",
  "provider-xai",
  "pubsub",
  "queue",
  "rbac-proxy",
  "sandbox-code-runner",
  "security-scan",
  "session-manager",
  "ide",
  "shell",
  "slack",
  "tailscale",
  "telegram-bot",
  "vscode",
  "web",
  "workflow",
  "worktree",
]);

// Stock page scripts that register their own configuration form in setup(host).
const pages = new Set([
  "browser",
  "code-runner",
  "context-manager",
  "control-plane",
  "database",
  "iii-cloud",
  "iii-directory",
  "iii-observability",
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
  "mesh",
  "provider-antigravity",
  "sentinel",
  "state",
  "storage",
  "stories",
  "tmux",
  "voice",
  "whatsapp",
]);

const scriptsOf = (manifest: UiManifest) => {
  const disabled = new Set(
    manifest.workers?.flatMap((item) => (item.enabled ? [] : [item.worker]))
  );
  const scripts = new Set<string>();
  const owners = new Set<string>();
  if (manifest.disabled !== true) {
    for (const asset of manifest.assets) {
      const [owner = ""] = asset.path.split("/");
      if (asset.kind === "script" && owner && !disabled.has(owner)) {
        scripts.add(asset.path);
        owners.add(owner);
      }
    }
  }
  const supplied = (id: string) =>
    scripts.has(`${id}/settings.js`) ||
    (bundled.has(id) && scripts.has("console/config-form.js")) ||
    (pages.has(id) && scripts.has(`${id}/page.js`));
  return { owners, supplied };
};

/**
 * Report possible gaps by form family. The caller joins the result to installed workers, since
 * configuration entries can outlive their worker. Pass null if the manifest could not be read.
 * No configuration value, schema or script content is needed.
 */
export const hiddenSettings = (
  list: ConfigurationList,
  manifest: UiManifest | null
): HiddenSettings[] => {
  const scripts = manifest && scriptsOf(manifest);
  const gaps = new Map<string, HiddenSettings["form"]>();
  for (const { id, metadata } of list.configurations) {
    if (id === "shell-ui" || id === "coder") {
      continue;
    }
    const family = metadata?.ui_form?.trim() ?? "";
    const worker = family === "" ? id : family;
    if (scripts?.supplied(id) === true || scripts?.supplied(worker) === true) {
      continue;
    }
    const uncertain =
      scripts === null || scripts.owners.has(id) || scripts.owners.has(worker);
    if (gaps.get(worker) !== "missing") {
      gaps.set(worker, uncertain ? "not_confirmed" : "missing");
    }
  }
  return [...gaps].map(([worker, form]) => ({ worker, form }));
};
