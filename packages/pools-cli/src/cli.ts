import { mkdirSync, rmdirSync } from "node:fs";
import paths from "node:path";
import { parseArgs } from "node:util";

import {
  NoticeError,
  current,
  signIn,
  logout,
  issue,
  originOf,
} from "./access.ts";
import type { Runtime } from "./access.ts";
import { runAdmin } from "./admin-commands.ts";
import { connectAccount } from "./admin.ts";
import type { OpenBrowser } from "./admin.ts";
import { configure, directory } from "./clients.ts";
import type { Client, Layout } from "./clients.ts";
import { doctor } from "./doctor.ts";

const help = [
  "pools login --url <https-origin> [--client codex|claude|t3]",
  "pools configure <codex|claude|t3>",
  "pools undo <codex|claude|t3> [--url <https-origin>]",
  "pools key --url <https-origin> [--static] [--show-reference]  (credential pipe only)",
  "pools rotate [--static [--show-reference]]  (static replacement requires a pipe)",
  "  --show-reference displays the new key ID on interactive stderr only",
  "pools tools <preview|upload>  (optional MCP counters)",
  "pools sign-in <account> [--url <https-origin>]",
  "pools admin status <account> [--url <https-origin>]",
  "pools admin disconnect <account> [--url <https-origin>]",
  "pools admin keys",
  "pools admin revoke <uuid>",
  "pools admin models",
  "pools admin models set <provider> <model> <enable|disable> --revision <n>",
  "pools admin rebaseline-enrollment <absolute-verified-release-directory> --url <origin>",
  "  Administrator commands open a separate browser sign-in. Use --url to select the trusted gateway.",
  "pools doctor  (one small inference request per provider)",
  "pools logout  (revoke session and all its keys)",
].join("\n");

export interface Terminal extends Runtime, Layout {
  readonly openBrowser: OpenBrowser;
  readonly tty: boolean;
  readonly stderrTTY: boolean;
  readonly writeKey: (key: string) => void;
}

const usage = (): never => {
  throw new NoticeError(help);
};
const clientOf = (name?: string): Client => {
  if (name === "codex" || name === "claude" || name === "t3") {
    return name;
  }
  return usage();
};

const argumentsOf = (args: string[]) => {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        revision: { type: "string" },
        url: { type: "string" },
        client: { type: "string" },
        static: { type: "boolean" },
        "show-reference": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      tokens: true,
    });
  } catch {
    return usage();
  }
};

const exclusive = async (rt: Terminal, task: () => Promise<void>) => {
  const folder = paths.join(rt.home, ".config", "pools");
  directory(folder);
  const lock = paths.join(folder, "session.lock");
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    throw new NoticeError(
      "Another session change may be running. Check ~/.config/pools/session.lock."
    );
  }
  try {
    await task();
  } finally {
    rmdirSync(lock);
  }
};

const writesKey = (
  command: string | undefined,
  isStatic: boolean | undefined
) => command === "key" || (command === "rotate" && isStatic === true);

const validateArgs = ({
  values,
  positionals,
  tokens,
}: ReturnType<typeof argumentsOf>) => {
  const [command, target] = positionals;
  if (
    command !== "admin" &&
    (positionals.length > 2 ||
      values.revision !== undefined ||
      (target !== undefined &&
        !["configure", "undo", "sign-in", "tools"].includes(command ?? "")))
  ) {
    usage();
  }
  const names = tokens.flatMap((token) =>
    token.kind === "option" ? [token.name] : []
  );
  if (new Set(names).size !== names.length) {
    usage();
  }
  if (values.client !== undefined && command !== "login") {
    usage();
  }
  if (
    values.url !== undefined &&
    !["login", "key", "undo", "admin", "sign-in"].includes(command ?? "")
  ) {
    usage();
  }
  if (values.static === true && command !== "key" && command !== "rotate") {
    usage();
  }
  if (values["show-reference"] === true && !writesKey(command, values.static)) {
    usage();
  }
};
const keyCommand = async (
  rt: Terminal,
  command: "key" | "rotate",
  values: ReturnType<typeof argumentsOf>["values"]
) => {
  const output = writesKey(command, values.static);
  if (output && rt.tty) {
    throw new NoticeError(
      "Pipe the credential directly to a client. Files and terminals are refused."
    );
  }
  const identity = await current(rt);
  if (command === "key" && originOf(values.url) !== identity.origin) {
    throw new NoticeError(
      "The configured gateway differs from the current login."
    );
  }
  const includeCredential = values["show-reference"] === true && rt.stderrTTY;
  const { key, reference } = await issue(
    rt,
    identity,
    values.static === true ? "static" : "short",
    { rotate: command === "rotate", includeCredential }
  );
  if (output) {
    rt.writeKey(key);
    if (includeCredential) {
      rt.tell(
        reference ??
          "Key issued. Reference unavailable. Do not guess the key ID."
      );
    }
  } else {
    rt.tell("Short keys rotated. Restart clients to refresh cached keys.");
  }
};
const toolCounters = async (rt: Terminal, target: string | undefined) => {
  const { preview, upload } = await import("@iii-workers/pools-tools/client");
  if (target === "preview") {
    rt.tell(JSON.stringify(preview(), null, 2));
    return;
  }
  if (target !== "upload") {
    return usage();
  }
  const identity = await current(rt);
  // Acquire before draining. A failed grant request leaves counts pending.
  // A submitted batch and its grant are never reused, even after a lost reply.
  let grant: string;
  try {
    const issued = await issue(rt, identity, "tools");
    grant = issued.key;
  } catch (error) {
    const reason =
      error instanceof NoticeError
        ? error.message
        : "The tools grant may have succeeded. Check the audit log before retrying.";
    throw new NoticeError(
      `${reason} This command did not drain local counters.`
    );
  }
  const result = await upload(identity.origin, grant, rt.home);
  if (result === "unavailable") {
    throw new NoticeError(
      "Tool counters unavailable. Check opt-in settings and connectivity. Counts may be missing. Do not replay an unconfirmed batch."
    );
  }
  rt.tell(
    result === "empty" ? "No pending counters." : "Weekly counters sent."
  );
};
export const run = async (rt: Terminal, args: string[]) => {
  const { values, positionals, tokens } = argumentsOf(args);
  const [command, target] = positionals;
  if (values.help === true || args.length === 0) {
    rt.tell(help);
    return;
  }
  validateArgs({ values, positionals, tokens });
  if (command === undefined) {
    return usage();
  }
  switch (command) {
    case "login": {
      const origin = originOf(values.url);
      const client =
        values.client === undefined ? undefined : clientOf(values.client);
      await exclusive(rt, async () => {
        await signIn(rt, origin);
        rt.tell("Signed in. Session saved in the OS keychain.");
        if (client) {
          rt.tell(configure(rt, client, origin, false));
        }
      });
      return;
    }
    case "logout": {
      await exclusive(rt, async () => {
        await logout(rt);
      });
      rt.tell("Session and keys revoked.");
      return;
    }
    case "configure":
    case "undo": {
      const client = clientOf(target);
      const stored =
        values.url === undefined
          ? await current(rt, command === "undo")
          : undefined;
      const origin = stored?.origin ?? originOf(values.url);
      rt.tell(configure(rt, client, origin, command === "undo"));
      return;
    }
    case "key":
    case "rotate": {
      await keyCommand(rt, command, values);
      return;
    }
    case "tools": {
      await toolCounters(rt, target);
      return;
    }
    case "admin": {
      await runAdmin(rt, positionals.slice(1), values.url, values.revision);
      return;
    }
    case "sign-in": {
      await connectAccount(rt, target, values.url, "sign-in");
      return;
    }
    case "doctor": {
      await doctor(rt, await current(rt));
      return;
    }
    default: {
      usage();
    }
  }
};
