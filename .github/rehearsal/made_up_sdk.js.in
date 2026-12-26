"use strict";
// Takes the place of 1Password's own client in a disposable pool, below the real worker. Everything
// above it is the packaged worker: its caller check, its queue, its cooldown and its status.
// No network. What it holds, how it behaves and what it was asked are files beside each other.
Object.defineProperty(exports, "__esModule", { value: true });
const fs = require("node:fs");
const { randomBytes } = require("node:crypto");

const real = require("./sdk-as-shipped.js");
const { RateLimitExceededError } = require("./errors.js");
for (const name of Object.keys(real)) {
  if (name !== "createClient") {
    exports[name] = real[name];
  }
}

const folder = process.env.MADE_UP_STORE ?? "/run/pool/state/store";
const vault = { id: "madeupvaultaaaaaaaaaaaaaaa", title: "Proof" };
const read = (name) => {
  try {
    return JSON.parse(fs.readFileSync(`${folder}/${name}`, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      return {};
    }
    throw error;
  }
};
const items = () => read("items.json");
const keep = (all) => {
  const next = `${folder}/items.${randomBytes(6).toString("hex")}`;
  fs.writeFileSync(next, JSON.stringify(all), { mode: 0o600 });
  fs.renameSync(next, `${folder}/items.json`);
};

// `behaviour.json` holds { read, write, token, ms, retry }. A missing word means "ok".
// "landed": the request does its work at 1Password, and only the answer never comes.
const asked = async (kind, side, done = false) => {
  const now = read("behaviour.json");
  const word = (side === "token" ? (now.token ?? now.read) : now[side]) ?? "ok";
  if (!done) {
    fs.appendFileSync(
      `${folder}/requests`,
      `${Date.now()} ${kind} ${word}\n`
    );
  }
  if (word === "silent" || (word === "landed" && done)) {
    // A network that drops everything. Node's own fetch gives up after five minutes.
    await new Promise((resolve) => {
      setTimeout(resolve, 300_000);
    });
    throw new Error("fetch failed");
  }
  if (now.ms > 0 && !done) {
    await new Promise((resolve) => {
      setTimeout(resolve, now.ms);
    });
  }
  if (word === "limited") {
    throw new RateLimitExceededError(
      `(429) Too Many Requests: You've reached the maximum number of this type of requests this service account is allowed to make.${now.retry ? ` Please retry in ${now.retry} or try other requests.` : ""}`
    );
  }
  if (word === "unreachable") {
    throw new Error("error sending request for url");
  }
  if (word === "refused") {
    throw new Error("invalid service account token");
  }
};

const shown = (id, item) => ({
  id,
  vaultId: vault.id,
  title: item.title,
  category: "Password",
  tags: item.tags,
  notes: "",
  fields: [
    {
      id: "password",
      title: "password",
      fieldType: "Concealed",
      value: item.value,
    },
  ],
  createdAt: new Date(item.at),
  updatedAt: new Date(item.at),
});
const found = (vaultId, id) => {
  const item = vaultId === vault.id ? items()[id] : undefined;
  if (item === undefined) {
    throw new Error("resource not found");
  }
  return item;
};

exports.createClient = async () => {
  await asked("sign-in", "token");
  return {
    vaults: {
      list: async () => {
        await asked("vaults", "read");
        return [vault];
      },
    },
    items: {
      list: async () => {
        await asked("list", "read");
        return Object.entries(items()).map(([id, item]) => shown(id, item));
      },
      get: async (vaultId, id) => {
        await asked("read", "read");
        return shown(id, found(vaultId, id));
      },
      create: async ({ title, tags, fields }) => {
        await asked("create", "write");
        const id = `madeup${randomBytes(10).toString("hex")}`;
        keep({
          ...items(),
          [id]: { title, tags, value: fields[0].value, at: Date.now() },
        });
        await asked("create", "write", true);
        return { id };
      },
      delete: async (vaultId, id) => {
        await asked("delete", "write");
        found(vaultId, id);
        const { [id]: _gone, ...rest } = items();
        keep(rest);
        await asked("delete", "write", true);
      },
    },
  };
};
