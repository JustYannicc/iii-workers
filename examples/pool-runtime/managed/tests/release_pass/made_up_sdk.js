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

// `behaviour.json` holds { read, write, token, ms, late, retry, accepts }. A missing word means "ok".
// `accepts` names the tokens that are good now. A client signed in with another one is refused everything.
// "landed": the request does its work at 1Password, and only the answer never comes.
const asked = async (auth, kind, side, done = false) => {
  const now = read("behaviour.json");
  const good = now.accepts === undefined || now.accepts.includes(auth);
  const word = good
    ? ((side === "token" ? (now.token ?? now.read) : now[side]) ?? "ok")
    : "refused";
  if (!done) {
    fs.appendFileSync(
      `${folder}/requests`,
      `${Date.now()} ${kind} ${word}\n`
    );
    // The same with the made-up token it came with.
    fs.appendFileSync(
      `${folder}/tokens`,
      `${Date.now()} ${kind} ${word} ${auth}\n`
    );
  }
  if (word === "silent" || (word === "landed" && done)) {
    // A server that takes the connection and never answers. 1Password's client 0.5.0 gave up after 300.75 seconds
    // (UND_ERR_HEADERS_TIMEOUT), and after 10.5 where no connection comes about.
    await new Promise((resolve) => {
      setTimeout(resolve, 300_750);
    });
    throw new Error("fetch failed");
  }
  // `ms` slows every request down, `late` only those that fail: the client gives up that late.
  const wait = word === "ok" ? now.ms : (now.late ?? now.ms);
  if (wait > 0 && !done) {
    await new Promise((resolve) => {
      setTimeout(resolve, wait);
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
  if (word === "odd") {
    // What the client says of an answer 451, with words of the store's own that nobody may ever see.
    throw new Error(
      "authentication error: unexpected status code in response: 451 Unavailable For Legal Reasons madeupodd"
    );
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

exports.createClient = async ({ auth }) => {
  const ask = async (kind, side, done) => {
    await asked(auth, kind, side, done);
  };
  await ask("sign-in", "token");
  return {
    vaults: {
      list: async () => {
        await ask("vaults", "read");
        return [vault];
      },
    },
    items: {
      list: async () => {
        await ask("list", "read");
        return Object.entries(items()).map(([id, item]) => shown(id, item));
      },
      get: async (vaultId, id) => {
        await ask("read", "read");
        return shown(id, found(vaultId, id));
      },
      create: async ({ title, tags, fields }) => {
        await ask("create", "write");
        const id = `madeup${randomBytes(10).toString("hex")}`;
        keep({
          ...items(),
          [id]: { title, tags, value: fields[0].value, at: Date.now() },
        });
        await ask("create", "write", true);
        return { id };
      },
      delete: async (vaultId, id) => {
        await ask("delete", "write");
        found(vaultId, id);
        const { [id]: _gone, ...rest } = items();
        keep(rest);
        await ask("delete", "write", true);
      },
    },
  };
};
