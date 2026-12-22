// @vitest-environment happy-dom
// The key page's own script, run on the page as connect sends it: it sends the key once, in the form's
// body, and shows it only once connect said where it is saved; and leaving the page takes it away.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

import { onTestFinished, test } from "vitest";

import { AGENT_KEY_PATH, makeKeyPage } from "../../src/agent-key-view.ts";

const DOOR = "https://mcp.example.org/mcp";
const SAVED = "Saved in 1Password as MCP_SERVER_CLIENT_LAPTOP_TOKEN.";

interface Sent {
  readonly path: string;
  readonly method: string;
  readonly fields: Record<string, string>;
}

/** Lets the page's own promises finish. */
const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each turn runs what the last one queued
    await setImmediate();
  }
};

const at = (id: string) => {
  const found = document.querySelector<HTMLElement>(`#${id}`);
  assert.ok(found, id);
  return found;
};

/** Types a label and presses Create key. */
const create = async (label: string) => {
  const input = document.querySelector<HTMLInputElement>("#label");
  assert.ok(input);
  input.value = label;
  at("make").dispatchEvent(
    new Event("submit", { bubbles: true, cancelable: true })
  );
  await settle();
};

/** The page in a document, its script run once, with `answer` standing for connect. */
const openPage = (answer: () => Promise<Response>) => {
  const { body } = makeKeyPage(DOOR, "first-token", "nonce");
  const main = /<main>(?<main>[\s\S]*)<\/main>/u.exec(body)?.groups?.main ?? "";
  const script = /<script nonce="nonce">(?<script>[\s\S]*)<\/script>/u.exec(
    main
  )?.groups?.script;
  assert.ok(script !== undefined);
  document.body.innerHTML = main.replace(/<script[\s\S]*<\/script>/u, "");
  onTestFinished(() => {
    document.body.innerHTML = "";
  });
  const sent: Sent[] = [];
  const copied: string[] = [];
  const leaving: (() => void)[] = [];
  const returning: ((event: { readonly persisted: boolean }) => void)[] = [];
  let reloads = 0;
  runInNewContext(script, {
    FormData,
    TextEncoder,
    URLSearchParams,
    Uint8Array,
    addEventListener: (
      type: string,
      listener: (event: { readonly persisted: boolean }) => void
    ) => {
      if (type === "pageshow") {
        returning.push(listener);
        return;
      }
      assert.equal(type, "pagehide");
      leaving.push(() => {
        listener({ persisted: false });
      });
    },
    crypto: globalThis.crypto,
    document,
    fetch: async (
      path: string,
      init: { readonly body: URLSearchParams; readonly method: string }
    ) => {
      sent.push({
        fields: Object.fromEntries(init.body),
        method: init.method,
        path,
      });
      return await answer();
    },
    location: {
      pathname: AGENT_KEY_PATH,
      reload: () => {
        reloads += 1;
      },
    },
    navigator: {
      clipboard: {
        writeText: async (text: string) => {
          copied.push(text);
          await Promise.resolve();
        },
      },
    },
  });
  return { copied, leaving, reloads: () => reloads, returning, sent };
};

const list = () => document.querySelector<HTMLTextAreaElement>("#functions");
const choose = (value: string) => {
  const choice = document.querySelector<HTMLInputElement>(
    `[name="limit"][value="${value}"]`
  );
  assert.ok(choice);
  choice.checked = true;
  choice.dispatchEvent(new Event("change", { bubbles: true }));
};

const kept = async () => await Promise.resolve(Response.json({ saved: SAVED }));

test("the key is sent once and shown with where it is saved and each agent's line", async () => {
  const page = openPage(kept);
  assert.equal(at("made").hidden, true);
  await create(" Work laptop ");
  const key = at("key").textContent;
  assert.match(key, /^[0-9a-f]{64}$/u);
  assert.deepEqual(
    page.sent.map(({ fields, method, path }) => ({
      key: fields.key,
      label: fields.label,
      limit: fields.limit,
      method,
      path,
      token: fields.token,
    })),
    [
      {
        key,
        label: " Work laptop ",
        limit: "all",
        method: "POST",
        path: AGENT_KEY_PATH,
        token: "first-token",
      },
    ]
  );
  assert.equal(at("made").hidden, false);
  assert.equal(at("make").hidden, true);
  assert.equal(at("named").textContent, "Work laptop");
  assert.equal(at("saved").textContent, SAVED);
  assert.equal(
    at("claude").textContent,
    `claude mcp add --scope user --transport http iii ${DOOR} --header "Authorization: Bearer ${key}"`
  );
  assert.ok(!at("codex").textContent.includes(key));
  assert.equal(at("t3").textContent, `Bearer ${key}`);
  document.querySelector<HTMLButtonElement>('[data-copy="key"]')?.click();
  await settle();
  assert.deepEqual(page.copied, [key]);
  for (const leave of page.leaving) {
    leave();
  }
  assert.ok(!document.body.innerHTML.includes(key));
});

test("two keys are never the same", async () => {
  const keys = new Set<string>();
  for (let made = 0; made < 3; made += 1) {
    openPage(kept);
    // oxlint-disable-next-line no-await-in-loop -- one page at a time in the one document
    await create("Laptop");
    keys.add(at("key").textContent);
  }
  assert.equal(keys.size, 3);
});

test("a refusal says why and shows no key; the person can try again with the token it gave", async () => {
  let asked = 0;
  const page = openPage(async () => {
    asked += 1;
    return await Promise.resolve(
      asked === 1
        ? Response.json(
            { reason: "It could not be saved.", token: "second-token" },
            { status: 503 }
          )
        : Response.json({ saved: SAVED })
    );
  });
  await create("Laptop");
  assert.equal(at("said").textContent, "It could not be saved.");
  assert.equal(at("made").hidden, true);
  assert.equal(at("key").textContent, "");
  assert.equal(
    document.activeElement,
    document.querySelector("#make button"),
    "the keyboard is back on the button"
  );
  await create("Laptop");
  assert.deepEqual(
    page.sent.map(({ fields }) => fields.token),
    ["first-token", "second-token"]
  );
  assert.notEqual(page.sent[0]?.fields.key, page.sent[1]?.fields.key);
  assert.equal(at("made").hidden, false);
});

test("a page the browser brings back from memory is loaded anew", () => {
  const page = openPage(kept);
  for (const persisted of [false, true]) {
    for (const back of page.returning) {
      back({ persisted });
    }
  }
  assert.equal(page.reloads(), 1);
});

test("a lost answer shows no key and says where to look", async () => {
  openPage(async () => await Promise.reject(new Error("gone")));
  await create("Laptop");
  assert.match(at("said").textContent, /may or may not have been added/u);
  assert.match(at("said").textContent, /revoke it there/u);
  assert.equal(at("key").textContent, "");
});

test("an answer that is not connect's shows no key and says it may work", async () => {
  // What iii's http worker answers when the call behind the page times out, and other odd answers.
  for (const { body, status } of [
    { body: { error: { code: "TIMEOUT", message: "too slow" } }, status: 500 },
    { body: { reason: { a: 1 } }, status: 502 },
    { body: {}, status: 200 },
    { body: null, status: 200 },
  ]) {
    const page = openPage(
      async () => await Promise.resolve(Response.json(body, { status }))
    );
    // oxlint-disable-next-line no-await-in-loop -- one page at a time in the one document
    await create("Laptop");
    assert.match(at("said").textContent, /may or may not have been added/u);
    assert.equal(document.activeElement, at("said"));
    assert.equal(at("made").hidden, true);
    assert.equal(at("key").textContent, "");
    const button = document.querySelector<HTMLButtonElement>("#make button");
    assert.equal(button?.disabled, true);
    assert.equal(page.sent.length, 1);
  }
});

test("when connect lost track of the key, its warning stays and the button is off", async () => {
  const reason = "It may or may not work. Look for it.";
  const page = openPage(
    async () =>
      await Promise.resolve(
        Response.json({ over: true, reason }, { status: 500 })
      )
  );
  await create("Laptop");
  assert.equal(at("said").textContent, reason);
  assert.equal(document.activeElement, at("said"));
  const button = document.querySelector<HTMLButtonElement>("#make button");
  assert.equal(button?.disabled, true);
  assert.equal(page.sent.length, 1);
});

test("no label sends nothing", async () => {
  const page = openPage(kept);
  await create("  ");
  assert.deepEqual(page.sent, []);
  assert.match(at("said").textContent, /label first/u);
});

test("the list is asked for, and sent, only for a key held to one", async () => {
  const page = openPage(kept);
  assert.deepEqual([at("list").hidden, list()?.disabled], [true, true]);
  choose("only");
  assert.deepEqual([at("list").hidden, list()?.disabled], [false, false]);
  const typed = list();
  assert.ok(typed);
  typed.value = "a::b";
  choose("all");
  assert.equal(list()?.disabled, true);
  choose("only");
  await create("Laptop");
  assert.deepEqual(
    page.sent.map(({ fields }) => [fields.limit, fields.functions]),
    [["only", "a::b"]]
  );
});
