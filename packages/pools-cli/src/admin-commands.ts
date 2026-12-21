import { Schema } from "effect";

import { NoticeError, malformed } from "./access.ts";
import { requireReply, unconfirmed } from "./admin-http.ts";
import type { AdminSession } from "./admin-http.ts";
import { withAdmin } from "./admin-session.ts";
import { connectAccount } from "./admin.ts";
import type { Terminal } from "./cli.ts";
import { prepareRebaseline } from "./rebaseline.ts";

const reference = Schema.String.check(Schema.isUUID(4), Schema.isLowercased());
const pageSize = 64;
const entry = Schema.Struct({
  credential: reference,
  kind: Schema.Literals(["short", "static", "tools"]),
  expiresAt: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 8_640_000_000_000_000 })
  ),
});
const page = Schema.Struct({
  keys: Schema.Array(entry).check(Schema.isMaxLength(pageSize)),
  next: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999_999_999 }))
  ),
});

const listKeys = async (rt: Terminal, admin: AdminSession) => {
  const rows = new Map<string, string>();
  const read = async (offset: number): Promise<void> => {
    const { keys, next } = requireReply(
      page,
      await admin.post("keys", { offset })
    );
    for (const { credential, kind, expiresAt } of keys) {
      if (admin.containsSecret(credential)) {
        throw malformed();
      }
      if (rows.has(credential)) {
        throw new NoticeError(
          "The key list changed. Run pools admin keys --url <same-origin> again."
        );
      }
      rows.set(
        credential,
        `${kind} ${credential} ${new Date(expiresAt).toISOString()}`
      );
    }
    if (next !== null) {
      if (keys.length !== pageSize || next !== offset + pageSize) {
        throw malformed();
      }
      await read(next);
    }
  };
  await read(0);
  rt.tell(
    rows.size === 0
      ? "No active keys."
      : ["Kind UUID Expires (UTC)", ...rows.values()].join("\n")
  );
};

const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const name = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
  Schema.makeFilter((value) => !/[\s\p{Cc}]/u.test(value))
);
const providerName = name.check(Schema.makeFilter((s) => s !== "*"));
const modelRow = Schema.Struct({
  provider: providerName,
  model: name,
  enabled: Schema.Boolean,
});
const catalog = Schema.Struct({ revision, models: Schema.Array(modelRow) });

const listModels = async (rt: Terminal, admin: AdminSession) => {
  const { revision: version, models } = requireReply(
    catalog,
    await admin.post("policy", {})
  );
  const rows = models.map(({ provider, model, enabled }) => {
    if (admin.containsSecret(provider) || admin.containsSecret(model)) {
      throw malformed();
    }
    return `${provider} ${model} ${enabled ? "enabled" : "disabled"}`;
  });
  rt.tell([`Revision ${version}`, "Provider Model Status", ...rows].join("\n"));
};

const usage = () =>
  new NoticeError(
    "Use pools admin models set <provider> <model> <enable|disable> --revision <n> with the revision from pools admin models --url <same-origin>."
  );
const setModel = (
  rt: Terminal,
  args: string[],
  version: string | undefined
) => {
  const [provider, model, operation] = args.slice(2);
  if (
    args.length !== 5 ||
    !Schema.is(providerName)(provider) ||
    !Schema.is(name)(model) ||
    (operation !== "enable" && operation !== "disable") ||
    version === undefined ||
    !/^(?:0|[1-9]\d*)$/u.test(version) ||
    !Number.isSafeInteger(Number(version))
  ) {
    throw usage();
  }
  const seen = Number(version);
  return async (admin: AdminSession) => {
    const reply = await admin.post("set", {
      provider,
      model,
      enabled: operation === "enable",
      revision: seen,
    });
    const next = requireReply(
      Schema.Struct({ revision }),
      reply,
      "set"
    ).revision;
    if (next !== seen && next !== seen + 1) {
      throw unconfirmed("set");
    }
    rt.tell(
      `Policy ${next === seen ? "unchanged" : "updated"}. Revision ${next}.`
    );
  };
};

export const runAdmin = async (
  rt: Terminal,
  args: string[],
  url: string | undefined,
  version: string | undefined
) => {
  const [command, target] = args;
  if (command === "models" && target === "set") {
    await withAdmin(rt, url, setModel(rt, args, version));
    return;
  }
  if (version !== undefined) {
    throw usage();
  }
  if ((command === "status" || command === "disconnect") && args.length === 2) {
    await connectAccount(rt, target, url, command);
    return;
  }
  if (command === "revoke" && args.length === 2) {
    if (!Schema.is(reference)(target)) {
      throw new NoticeError("Supply the full lowercase UUID of a key.");
    }
    await withAdmin(rt, url, async (admin) => {
      if (admin.containsSecret(target)) {
        throw new NoticeError("Supply a key UUID.");
      }
      requireReply(
        Schema.Struct({ revoked: Schema.Literal(true) }),
        await admin.post("revoke", { credential: target }),
        "revoke"
      );
      rt.tell("Key revoked.");
    });
    return;
  }
  if (command === "rebaseline-enrollment" && args.length === 2) {
    if (url === undefined) {
      throw new NoticeError(
        "Use --url with the trusted HTTPS gateway origin for enrollment rebaseline."
      );
    }
    // Check all local paths before asking anyone to sign in.
    const checked = prepareRebaseline(
      target ?? "",
      rt.env.ACCESS_CONFIG_FILE,
      rt.env.POOL_NAME
    );
    await withAdmin(rt, url, (admin) => {
      admin.rebaselineEnrollment(checked);
    });
    rt.tell("Enrollment rebaseline complete. Earlier usage days have no data.");
    return;
  }
  if ((command === "keys" || command === "models") && args.length === 1) {
    if (!rt.stderrTTY) {
      throw new NoticeError(
        "Use an interactive terminal to list key references or models."
      );
    }
    const list = command === "keys" ? listKeys : listModels;
    await withAdmin(rt, url, async (admin) => {
      await list(rt, admin);
    });
    return;
  }
  throw new NoticeError(
    "Use pools admin keys, revoke, status, disconnect, models or rebaseline-enrollment. See pools --help."
  );
};
