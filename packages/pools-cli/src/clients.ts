import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import paths from "node:path";
import { isDeepStrictEqual } from "node:util";

import { Schema } from "effect";
import { applyEdits, modify, parseTree } from "jsonc-parser";
import type { Node, ParseError } from "jsonc-parser";

import { NoticeError, originOf } from "./access.ts";

export interface Layout {
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
  readonly node: string;
  readonly script: string;
}
export type Client = "codex" | "claude" | "t3";

const conflict = (): never => {
  throw new NoticeError(
    "Client configuration exists or changed. Close the client and check its settings before retrying."
  );
};

export const directory = (path: string) => {
  if (!paths.isAbsolute(path)) {
    return conflict();
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (
    !info.isDirectory() ||
    (process.getuid &&
      (info.uid !== process.getuid() ||
        /[2367].$|[2367]$/u.test(info.mode.toString(8))))
  ) {
    return conflict();
  }
};

const previous = (file: string) => {
  if (!existsSync(file)) {
    return;
  }
  const info = lstatSync(file);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > 4_194_304 ||
    (process.getuid &&
      (info.uid !== process.getuid() ||
        /[2367].$|[2367]$/u.test(info.mode.toString(8))))
  ) {
    return conflict();
  }
  return readFileSync(file, "utf-8");
};

// Reserve the current entry before checking it. An editor that replaces the
// name concurrently wins. Keep the original alongside it for recovery.
export const replaceExisting = (
  file: string,
  before: string,
  temp: string | undefined
) => {
  const recovery = `${file}.pools-recovery-${randomUUID()}`;
  renameSync(file, recovery);
  try {
    if (previous(recovery) !== before) {
      return conflict();
    }
    if (temp !== undefined) {
      linkSync(temp, file);
    }
  } catch {
    try {
      linkSync(recovery, file);
    } catch {
      throw new NoticeError(
        "Concurrent client edit. Original saved beside the file with a .pools-recovery- suffix."
      );
    }
    unlinkSync(recovery);
    return conflict();
  }
  if (previous(recovery) !== before) {
    throw new NoticeError(
      "The previous file changed. Check the .pools-recovery- file beside it."
    );
  }
  unlinkSync(recovery);
};
const replace = (
  file: string,
  before: string | undefined,
  after: string | undefined
) => {
  if (before === after) {
    return;
  }
  if (after === undefined && before !== undefined) {
    replaceExisting(file, before, undefined);
    return;
  }
  if (after === undefined) {
    return conflict();
  }
  const temp = `${file}.${randomUUID()}`;
  writeFileSync(temp, after, { flag: "wx", mode: 0o600, flush: true });
  try {
    if (before === undefined) {
      linkSync(temp, file);
    } else {
      replaceExisting(file, before, temp);
    }
  } finally {
    unlinkSync(temp);
  }
};

const helper = (layout: Layout, origin: string) => {
  for (const path of [layout.node, layout.script]) {
    if (!paths.isAbsolute(path) || !/^[\w/ .:+@()\\-]+$/u.test(path)) {
      throw new NoticeError(
        "Use a stable installation path without shell metacharacters."
      );
    }
  }
  return [layout.node, layout.script, "key", "--url", originOf(origin)];
};

const codex = (layout: Layout, origin: string) => {
  const [, ...args] = helper(layout, origin);
  const command = layout.node;
  return {
    name: "Pools",
    base_url: `${origin}/v1`,
    wire_api: "responses",
    requires_openai_auth: false,
    auth: { command, args, refresh_interval_ms: 300_000, timeout_ms: 15_000 },
  };
};

const table = (
  values: Partial<ReturnType<typeof codex>> | ReturnType<typeof codex>["auth"]
) =>
  Object.entries(values)
    .map(([key, value]) => `${key} = ${JSON.stringify(value)}`)
    .join("\n");

type ProfileVersion = "current" | "legacy";

const profile = (layout: Layout, origin: string, version: ProfileVersion) => {
  const { auth, ...provider } = codex(layout, origin);
  return [
    'model_provider = "pools"',
    ...(version === "current" ? ['web_search = "disabled"'] : []),
    "[model_providers.pools]",
    table(provider),
    "[model_providers.pools.auth]",
    table(auth),
    "",
  ].join("\n");
};

const claude = (layout: Layout, origin: string) => {
  if (process.platform === "win32") {
    throw new NoticeError("The Claude Code helper requires a POSIX shell.");
  }
  const command = helper(layout, origin)
    .map((value) => `'${value}'`)
    .join(" ");
  return `${JSON.stringify(
    {
      apiKeyHelper: command,
      env: {
        ANTHROPIC_BASE_URL: origin,
        CLAUDE_CODE_API_KEY_HELPER_TTL_MS: "300000",
        ANTHROPIC_API_KEY: "",
        ANTHROPIC_AUTH_TOKEN: "",
        CLAUDE_CODE_OAUTH_TOKEN: "",
        ANTHROPIC_CUSTOM_HEADERS: "",
      },
    },
    null,
    2
  )}\n`;
};

const flags = (
  prefix: string,
  entries: Partial<ReturnType<typeof codex>> | ReturnType<typeof codex>["auth"]
) =>
  Object.entries(entries).map(
    ([name, value]) => `-c '${prefix}${name}=${JSON.stringify(value)}'`
  );

const instance = (layout: Layout, origin: string, version: ProfileVersion) => {
  const { auth, ...provider } = codex(layout, origin);
  return {
    driver: "codex",
    displayName: "Pools",
    config: {
      setupMode: "existing",
      launchArgs: [
        "-c 'model_provider=\"pools\"'",
        ...(version === "current" ? ["-c 'web_search=\"disabled\"'"] : []),
        ...flags("model_providers.pools.", provider),
        ...flags("model_providers.pools.auth.", auth),
      ].join(" "),
    },
  };
};

const validate = (node: Node) => {
  const keys = new Set<string>();
  for (const child of node.children ?? []) {
    if (child.type === "property") {
      const key = String(child.children?.[0]?.value);
      if (keys.has(key)) {
        return conflict();
      }
      keys.add(key);
    }
    validate(child);
  }
};
const object = (value: unknown): value is Record<string, Schema.Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const document = (raw: string) => {
  const errors: ParseError[] = [];
  const tree = parseTree(raw, errors, {
    disallowComments: true,
    allowTrailingComma: false,
  });
  if (!tree || errors.length) {
    return conflict();
  }
  validate(tree);
  const value: unknown = JSON.parse(raw);
  if (!object(value)) {
    return conflict();
  }
  return value;
};

const updateT3 = (
  before: string | undefined,
  expected: ReturnType<typeof instance>,
  legacy: ReturnType<typeof instance> | undefined,
  undo: boolean
) => {
  if (before === undefined) {
    throw new NoticeError(
      "Start T3 Code once, then quit it before configuring Pools."
    );
  }
  const settings = document(before);
  const existing = settings.providerInstances ?? {};
  if (!object(existing) || settings.providerInstances === null) {
    return conflict();
  }
  const instances = Object.fromEntries(Object.entries(existing));
  const installed = Object.hasOwn(instances, "pools");
  if (installed) {
    const current = isDeepStrictEqual(instances.pools, expected);
    if (!current && !isDeepStrictEqual(instances.pools, legacy)) {
      return conflict();
    }
    if (current && !undo) {
      return before;
    }
  }
  if (undo) {
    if (!installed) {
      return before;
    }
    delete instances.pools;
  } else {
    instances.pools = expected;
  }
  settings.providerInstances = instances;
  const result = applyEdits(
    before,
    modify(
      before,
      ["providerInstances", "pools"],
      undo ? undefined : expected,
      {}
    )
  );
  if (!isDeepStrictEqual(settings, document(result))) {
    return conflict();
  }
  return result;
};

const edit = (
  layout: Layout,
  client: Client,
  origin: string,
  undo: boolean,
  legacy: Layout | undefined
) => {
  const { home, env } = layout;
  if (client === "t3") {
    if (!undo && env.T3CODE_CODEX_LAUNCH_ARGS !== undefined) {
      throw new NoticeError(
        "Unset T3CODE_CODEX_LAUNCH_ARGS before configuring T3 Code."
      );
    }
    const file = paths.join(
      env.T3CODE_HOME ?? paths.join(home, ".t3"),
      "userdata",
      "settings.json"
    );
    if (!existsSync(file)) {
      throw new NoticeError(
        "Start T3 Code once and quit before editing its settings."
      );
    }
    directory(paths.dirname(file));
    const before = previous(file);
    const after = updateT3(
      before,
      instance(layout, origin, "current"),
      legacy && instance(legacy, origin, "legacy"),
      undo
    );
    replace(file, before, after);
    return undo
      ? "Removed Pools from T3 Code."
      : "Restart T3 Code and select the Pools provider.";
  }
  const file =
    client === "codex"
      ? paths.join(
          env.CODEX_HOME ?? paths.join(home, ".codex"),
          "pools.config.toml"
        )
      : paths.join(home, ".config", "pools", "claude.json");
  directory(paths.dirname(file));
  const expected =
    client === "codex"
      ? profile(layout, origin, "current")
      : claude(layout, origin);
  const before = previous(file);
  if (
    before !== undefined &&
    before !== expected &&
    !(
      client === "codex" &&
      legacy &&
      before === profile(legacy, origin, "legacy")
    )
  ) {
    return conflict();
  }
  replace(file, before, undo ? undefined : expected);
  if (undo) {
    return "Removed the Pools profile.";
  }
  return client === "codex"
    ? "Run codex --profile pools."
    : 'Run claude --settings "$HOME/.config/pools/claude.json" in a shell without provider credentials.';
};

// Retain the original helper paths so that a package or runtime upgrade
// cannot strand a profile. Never execute paths read from this record.
const Installation = Schema.fromJsonString(
  Schema.Struct({
    node: Schema.String,
    script: Schema.String,
    profileVersion: Schema.optionalKey(Schema.Literal(2)),
  })
);
export const configure = (
  layout: Layout,
  client: Client,
  origin: string,
  undo: boolean
) => {
  const folder = paths.join(layout.home, ".config", "pools");
  directory(folder);
  const base = {
    t3: layout.env.T3CODE_HOME ?? paths.join(layout.home, ".t3"),
    codex: layout.env.CODEX_HOME ?? paths.join(layout.home, ".codex"),
    claude: folder,
  };
  const target = base[client];
  const id = createHash("sha256").update(target).digest("hex").slice(0, 16);
  const record = paths.join(folder, `${client}-${id}.json`);
  const before = previous(record);
  const saved =
    before === undefined || (client === "claude" && !undo)
      ? undefined
      : Schema.decodeUnknownSync(Installation)(before);
  const original = saved
    ? { ...layout, node: saved.node, script: saved.script }
    : layout;
  // Removing the search setting from a current profile is a user edit.
  const legacy = saved?.profileVersion === undefined ? original : undefined;
  if (undo) {
    const result = edit(original, client, origin, true, legacy);
    replace(record, before, undefined);
    return result;
  }
  const result = edit(layout, client, origin, false, legacy);
  replace(
    record,
    before,
    JSON.stringify({
      node: layout.node,
      script: layout.script,
      ...(client !== "claude" && { profileVersion: 2 }),
    })
  );
  return result;
};
