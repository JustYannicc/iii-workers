// A stand-in for connect and for Todoist's sync endpoint, for the live proof of the task event: it
// registers as `connect` on a scratch engine and answers what the todoist worker asks. Never run it
// against an engine where the real connect runs. Tasks are changed by lines on stdin:
// `add <id>`, `complete <id>`, `edit <id>`, `delete <id>`.
import { createInterface } from "node:readline";

import { registerWorker } from "iii-sdk";

interface Item {
  id: string;
  project_id: string;
  content: string;
  checked: boolean;
  is_deleted: boolean;
  added_at: string;
  updated_at: string;
  completed_at: string | null;
  revision: number;
}

const items = new Map<string, Item>();
let revision = 0;
let syncs = 0;

const change = (line: string) => {
  const [verb, id] = line.trim().split(/\s+/u);
  if (id === undefined) {
    return;
  }
  revision += 1;
  const now = new Date().toISOString();
  const item = items.get(id) ?? {
    added_at: now,
    checked: false,
    completed_at: null,
    content: `private words of ${id}`,
    id,
    is_deleted: false,
    project_id: "p1",
    revision,
    updated_at: now,
  };
  if (verb === "complete") {
    item.checked = true;
    item.completed_at = now;
  }
  if (verb === "delete") {
    item.is_deleted = true;
  }
  item.updated_at = now;
  item.revision = revision;
  items.set(id, item);
  console.log(`changed ${verb} ${id} at revision ${revision}`);
};

createInterface({ input: process.stdin }).on("line", change);

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const iii = registerWorker(url, { workerName: "connect" });

// Never stand in where a real connect serves: its accounts would be shadowed.
const listed: unknown = await iii.call({
  function_id: "engine::functions::list",
  payload: {},
});
if (JSON.stringify(listed).includes('"connect::request"')) {
  await iii.shutdown();
  throw new Error(
    "connect::request is already served on this engine: run the stand-in on a scratch engine."
  );
}

// oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
iii.registerFunction("connect::services::register", async () => ({}), {
  description: "Stand-in: accepts any service.",
});

const account = {
  account: "work",
  connected_at: "2026-01-01T00:00:00.000Z",
  default: true,
  display_name: "work",
  identity: { id: "1", name: "work" },
  labels: [],
  scopes: [],
  service: "todoist",
  services: ["todoist"],
  sign_in_url: "https://engine.example.com/connect/start",
  status: "connected",
};

iii.registerFunction(
  "connect::accounts::get",
  async () => await Promise.resolve(account),
  {
    description: "Stand-in: one connected account, work.",
  }
);

iii.registerFunction(
  "connect::accounts::list",
  async () => await Promise.resolve({ accounts: [account] }),
  { description: "Stand-in: the connected Todoist accounts." }
);

iii.registerFunction(
  "connect::request",
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (input: {
    account?: string;
    path: string;
    body?: { sync_token?: string };
  }) => {
    if (input.path !== "/api/v1/sync") {
      return {
        account: "work",
        body: { error: "not in the stand-in" },
        content_type: null,
        headers: {},
        labels: [],
        status: 404,
      };
    }
    syncs += 1;
    const token = input.body?.sync_token ?? "*";
    const since = token === "*" ? -1 : Number(token);
    const answer = [...items.values()].flatMap(
      ({ revision: changedAt, ...item }) => (changedAt > since ? [item] : [])
    );
    console.log(`sync ${syncs} from ${token}: ${answer.length} items`);
    return {
      account: input.account ?? "work",
      body: { items: answer, sync_token: String(revision) },
      content_type: "application/json",
      headers: {},
      labels: [],
      status: 200,
    };
  },
  { description: "Stand-in: Todoist's sync endpoint over the items in memory." }
);
