// The files `pnpm engine` writes, as plain functions of their inputs: the scratch engine's
// worker-compose.yaml, the loopback settings of its http and storage, and the worktree's .env.
import { isMap, parseDocument, stringify } from "yaml";

import { ALLOW_SHARED } from "./scratch-engine.ts";
import { isRecord } from "./worker-shape.ts";

/** The stock workers a proof usually needs, at versions compose resolves for iii 0.27. */
export const STOCK_CONTAINERS = {
  http: { version: "0.23.7", worker: "package://http" },
  secrets: { version: "0.2.4", worker: "package://secrets" },
  state: { version: "0.23.5", worker: "package://state" },
  storage: {
    start_after: ["secrets"],
    version: "0.2.11",
    worker: "package://storage",
  },
} as const;

/** The local bucket every scratch engine has. */
export const SCRATCH_BUCKET = "scratch";

/** A setting's value: a word or number, or a map of them. */
type Setting = string | number | { readonly [key: string]: Setting };

/** The settings that keep http and storage on 127.0.0.1, by configuration entry id. */
export const loopbackSettings = (httpPort: number) =>
  ({
    "default-http": { host: "127.0.0.1", port: httpPort },
    "default-storage": {
      buckets: { [SCRATCH_BUCKET]: { provider: "local" } },
      providers: {
        local: {
          data_dir: "data/storage",
          http: { bind_address: "127.0.0.1:0" },
        },
      },
    },
  }) satisfies Record<string, Setting>;

/** Each word or number in `setting`, with the keys that lead to it. */
const leaves = (
  setting: Setting,
  at: readonly string[] = []
): (readonly [readonly string[], string | number])[] =>
  isRecord(setting)
    ? Object.entries(setting).flatMap(([key, value]) =>
        leaves(value, [...at, key])
      )
    : [[at, setting]];

/**
 * The configuration worker's stored entry `old` with `settings` set in its value, anything else
 * a person set kept. Compose's `config_override` holds in memory only; this is what the stored
 * entry says, so a later `configuration::set` or restart keeps the listeners on loopback.
 */
export const settingsFile = (old: string, settings: Setting): string => {
  const document = parseDocument(old);
  for (const [keys, value] of leaves(settings)) {
    // A key that holds no map yet (`local: null`) gets an empty one first.
    for (const end of keys.keys()) {
      const prefix = ["value", ...keys.slice(0, end)];
      if (!isMap(document.getIn(prefix, true))) {
        document.setIn(prefix, document.createNode({}));
      }
    }
    document.setIn(["value", ...keys], value);
  }
  return document.toString();
};

/**
 * A compose project that owns its engine on `port` and binds everything to 127.0.0.1:
 * configuration (supplied by the engine) on files in `config/`, state, secrets, storage with one
 * local bucket, and http on `httpPort`.
 */
export const composeFile = (port: number, httpPort: number): string => {
  const common = { restart: "always", working_dir: "." };
  const settings = loopbackSettings(httpPort);
  return `# Written by \`pnpm engine\`; rewritten on every start. Loopback only.\n${stringify(
    {
      containers: {
        http: {
          ...STOCK_CONTAINERS.http,
          ...common,
          config_override: settings["default-http"],
        },
        secrets: { ...STOCK_CONTAINERS.secrets, ...common },
        state: { ...STOCK_CONTAINERS.state, ...common },
        storage: {
          ...STOCK_CONTAINERS.storage,
          ...common,
          config_override: settings["default-storage"],
        },
      },
      engine: {
        url: `ws://127.0.0.1:${port}`,
        workers: {
          configuration: {
            adapter: { config: { directory: "./config" }, name: "fs" },
          },
        },
      },
      namespace: "default",
      startup_timeout: "180s",
    }
  )}`;
};

const KEY = /^\s*(?:export\s+)?(?<key>[A-Za-z_][A-Za-z0-9_]*)\s*=/u;

/**
 * `.env` (`old`, empty when there is none) with III_URL set to `url`: every other line kept as it was, III_URL replaced where it
 * stood or added at the end. `carried` names the other keys, so the caller can say which it kept;
 * `dropped` names III_ALLOW_SHARED_ENGINE when the old file had it, the one key never carried.
 */
export const nextEnv = (old: string, url: string) => {
  const line = `III_URL=${url}`;
  const lines = old.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  const carried: string[] = [];
  const dropped: string[] = [];
  let placed = false;
  const kept = lines.flatMap((current) => {
    const key = KEY.exec(current)?.groups?.key;
    if (key === ALLOW_SHARED) {
      // The override is for one command; a file that kept it would waive every check after.
      dropped.push(key);
      return [];
    }
    if (key !== "III_URL") {
      if (key !== undefined && !carried.includes(key)) {
        carried.push(key);
      }
      return [current];
    }
    if (placed) {
      return [];
    }
    placed = true;
    return [line];
  });
  if (!placed) {
    kept.push(line);
  }
  return { carried, dropped, text: `${kept.join("\n")}\n` };
};
