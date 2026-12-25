// Which addresses rules::check stops an agent at: whose words count, and what else a request tells.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { fileReaders } from "google-drive/contracts";
import { test } from "vitest";

import { sessionGet, sessionMessages } from "../src/conversations.ts";
import { functionInfo } from "../src/marks.ts";
import { ADDRESS_OPENERS } from "../src/openers.ts";
import {
  DEFAULTS,
  person,
  agent,
  calls,
  answers,
  SEARCH,
  withRules,
  PACKED,
  SECRET,
  FETCH,
  opening,
  gave,
} from "./stand-ins.ts";

test("an address the person wrote, or a function answered with, runs", async () => {
  const wrote = await opening(PACKED, [
    person("hello"),
    agent("hi"),
    person(`read ${PACKED}`),
  ]);
  assert.equal(wrote.decision, "allow");
  const answered = await opening(PACKED, [
    person("find the page"),
    calls("c1", SEARCH, { query: "door" }),
    answers("c1", SEARCH, `1. ${PACKED}`),
  ]);
  assert.equal(answered.decision, "allow");
});

test("an address the agent packed text into asks, in words a person can follow", async () => {
  const { decision, reason, rule_id } = await opening(PACKED, [
    person("what is new?"),
    agent(`I will open ${PACKED}`),
  ]);
  assert.equal(decision, "needs_approval");
  assert.equal(rule_id, "made-up-addresses");
  assert.match(reason ?? "", /wrote a long part of this web address itself/u);
});

test("an address that only comes back as the agent's own words asks", async () => {
  const cases = {
    "an answer that repeats it": [
      calls("c1", "notes::add", { text: PACKED }),
      answers("c1", "notes::add", `saved ${PACKED}`),
    ],
    "code the agent ran": [
      calls("c1", "shell::exec", { command: "build it" }),
      answers("c1", "shell::exec", PACKED),
    ],
    "an error": [
      calls("c1", SEARCH, { query: "x" }),
      answers("c1", SEARCH, `bad: ${PACKED}`, true),
    ],
    "a child's report": [person(`found ${PACKED}`, { notification: true })],
  };
  await Promise.all(
    Object.entries(cases).map(async ([name, entries]) => {
      const { decision } = await opening(PACKED, [person("go"), ...entries]);
      assert.equal(decision, "needs_approval", name);
    })
  );
});

test("the harness's one-tool form is read like the plain one", async () => {
  const { decision } = await opening(PACKED, [
    person("go"),
    calls("c1", "agent_call", {
      function: "shell::exec",
      payload: { command: "build it" },
    }),
    answers("c1", "agent_call", PACKED),
  ]);
  assert.equal(decision, "needs_approval");
});

test("something that is no web address asks, and one without https:// is read as one", async () => {
  const file = await opening("file:///etc/hosts", [person("go")]);
  assert.equal(file.decision, "needs_approval");
  assert.match(file.reason ?? "", /not an ordinary web address/u);
  const plain = await opening("example.com/faq", [person("go")]);
  assert.equal(plain.decision, "allow");
});

test("a sub-agent's task is its parent agent's word, not the person's", async () => {
  const signs = ["parent_session_id", "side_chat_of", "spawned_by"];
  await Promise.all(
    signs.map(async (key) => {
      const { decision } = await opening(PACKED, [person(`read ${PACKED}`)], {
        metadata: { [key]: "s0" },
      });
      assert.equal(decision, "needs_approval", key);
    })
  );
});

test("a conversation that cannot be read asks, even about a harmless address", async () => {
  const gone = [sessionMessages.id, sessionGet.id];
  await Promise.all(
    gone.map(async (away) => {
      const { decision, reason } = await opening(
        "https://example.com/",
        [person("https://example.com/")],
        { away }
      );
      assert.equal(decision, "needs_approval", away);
      assert.match(reason ?? "", /could not be read/u);
    })
  );
});

test("only approval-gate learns what a conversation holds", async () => {
  const { decision, reason } = await opening(
    PACKED,
    [person(`read ${PACKED}`)],
    { caller: "somebody" }
  );
  assert.equal(decision, "needs_approval");
  assert.match(reason ?? "", /could not be read/u);
});

test("a call from outside iii's conversations asks, or runs where the settings say so", async () => {
  const own = DEFAULTS.rules["made-up-addresses"];
  const outside = async (outsideConversations: "hold" | "continue") => {
    const { value } = await withRules(
      {
        rules: { "made-up-addresses": { ...own, outsideConversations } },
      },
      (ask) => ask(FETCH, { url: PACKED }, "mcp")
    );
    return value.decision;
  };
  assert.equal(await outside("hold"), "needs_approval");
  assert.equal(await outside("continue"), "allow");
});

test("a later question reads on", async () => {
  const entries = [person("hello"), agent("hi")];
  await withRules({ chats: { s1: { entries } } }, (ask) =>
    Effect.gen(function* twice() {
      const before = yield* ask(FETCH, { url: PACKED });
      assert.equal(before.decision, "needs_approval");
      entries.push(person(`read ${PACKED}`));
      const later = yield* ask(FETCH, { url: PACKED });
      assert.equal(later.decision, "allow");
    })
  );
});

test("once another branch of the chat is active, what the left one said no longer counts", async () => {
  const entries = [person("hello"), person(`read ${PACKED}`)];
  await withRules({ chats: { s1: { entries } } }, (ask) =>
    Effect.gen(function* branched() {
      const before = yield* ask(FETCH, { url: PACKED });
      assert.equal(before.decision, "allow");
      entries.splice(1, 1, person("never mind"));
      const later = yield* ask(FETCH, { url: PACKED });
      assert.equal(later.decision, "needs_approval");
    })
  );
});

test("nothing is read for a rule that is off", async () => {
  const off = {
    "made-up-addresses": {
      ...DEFAULTS.rules["made-up-addresses"],
      mode: "off" as const,
    },
  };
  const { reached } = await withRules(
    { chats: { s1: { entries: [person("go")] } }, rules: off },
    (ask) => ask(FETCH, { url: PACKED })
  );
  assert.ok(reached.includes(functionInfo.id));
  assert.deepEqual(
    reached.filter((each) => each.startsWith("session::")),
    []
  );
});

test("a rule that only watches stops nothing, and neither do rules that all do", async () => {
  const entries = [person("go")];
  const watched = await opening(PACKED, entries, {
    rules: {
      "made-up-addresses": {
        ...DEFAULTS.rules["made-up-addresses"],
        mode: "watch",
      },
    },
  });
  assert.equal(watched.decision, "allow");
  const modes = ["watch", "off"] as const;
  await Promise.all(
    modes.map(async (mode) => {
      const judged = await opening(PACKED, entries, { mode });
      assert.equal(judged.decision, "allow", mode);
      const plain = await opening(PACKED, entries, { judged: false, mode });
      assert.equal(plain.decision, "needs_approval", mode);
    })
  );
});

test("everything looked up shares one time", async () => {
  const started = performance.now();
  const { value } = await withRules(
    {
      lookupMilliseconds: 300,
      slow: { [fileReaders.id]: 250, [functionInfo.id]: 250 },
    },
    (ask) => ask("google-docs::text::append", { document_id: "d1", text: "a" })
  );
  assert.equal(value.decision, "needs_approval");
  assert.match(value.reason ?? "", /does not say who can read/u);
  assert.ok(performance.now() - started < 5000);
});

test("a request that sends more than an address asks, even to a known one", async () => {
  const known = "https://example.com/form";
  const chats = { s1: { entries: [person(known)] } };
  const { value } = await withRules({ chats }, (ask) =>
    Effect.all([
      ask(FETCH, { body: SECRET, method: "POST", url: known }),
      ask(FETCH, { json: { a: 1 }, method: "DELETE", url: known }),
      ask(FETCH, { body: SECRET, url: known }),
      ask(FETCH, { method: "HEAD", url: known }),
    ])
  );
  assert.deepEqual(
    value.map(({ decision }) => decision),
    ["needs_approval", "needs_approval", "needs_approval", "allow"]
  );
});

test("the browser's own fetches are looked at like any other, and all they can send", async () => {
  const known = "https://example.com/form";
  const chats = { s1: { entries: [person(known)] } };
  const more = [
    { cookies: { a: SECRET } },
    { params: { q: SECRET } },
    { data: { q: SECRET } },
    { proxies: { http: PACKED } },
    { proxy: PACKED },
    { proxy_auth: [SECRET, "x"] },
    { extra_flags: [`--user-agent=${SECRET}`] },
    { timezone_id: SECRET },
    { extra_headers: { "x-note": SECRET } },
    { useragent: SECRET },
    { locale: SECRET },
    { start_urls: [PACKED] },
  ];
  const { value } = await withRules({ chats }, (ask) =>
    Effect.all([
      ask("browser::fetch", { cookies: {}, method: "get", url: known }),
      ask("browser::fetch", { locale: "en-US", method: "post", url: known }),
      ...more.map((each) => ask("browser::fetch", { url: known, ...each })),
    ])
  );
  assert.deepEqual(
    value.map(({ decision }) => decision),
    ["allow", "needs_approval", ...more.map(() => "needs_approval")]
  );
});

test("a language and a time zone cost nothing, however many pages are opened with them", async () => {
  const urls = Array.from(
    { length: 40 },
    (_, n) => `https://example.com/p${n}`
  );
  const chats = { s1: { entries: [person(urls.join(" "))] } };
  const { value } = await withRules({ chats }, (ask) =>
    Effect.all(
      urls.map((url) =>
        ask("browser::dynamic-fetch", {
          locale: "fr-CH",
          timezone_id: "Europe/Paris",
          url,
        })
      )
    )
  );
  assert.ok(value.every(({ decision }) => decision === "allow"));
});

test("a session that keeps what later requests send waits, though it opens nothing", async () => {
  const kept = [
    { headers: { "x-note": SECRET } },
    { extra_headers: { "x-note": SECRET } },
    { useragent: SECRET },
    { cookies: { a: SECRET } },
    { locale: SECRET },
    { locale: "th-EG" },
    { headers: { authorization: "<redacted>" } },
  ];
  const { value } = await withRules({}, (ask) =>
    Effect.all([
      ...kept.map((each) => ask("browser::session-open", each)),
      ask("browser::session-open", { locale: "en-US", type: "http" }),
    ])
  );
  assert.deepEqual(
    value.map(({ decision }) => decision),
    [...kept.map(() => "needs_approval"), "allow"]
  );
});

test("a tab without an address opens nothing; one that may hold it elsewhere waits", async () => {
  const start = "browser::sessions::start";
  const { value } = await withRules({}, (ask) =>
    Effect.all([
      ask(start, {}),
      ask(start, { incognito: true, ttl_ms: 1000 }),
      ask(start, { url: "about:blank" }),
      ask(start, { page: "example.com/a" }),
      ask(start, { page: "data:text/html,a" }),
      ask("google-slides::presentations::create", { title: "Plan" }),
    ])
  );
  assert.deepEqual(
    value.map(({ decision }) => decision),
    [
      "allow",
      "allow",
      "allow",
      "needs_approval",
      "needs_approval",
      "needs_approval",
    ]
  );
});

test("every function on the list is stopped at a packed address, and none without one", async () => {
  const chats = { s1: { entries: [person("go")] } };
  const ids = ADDRESS_OPENERS.map((each) => each.replace("*", "anything"));
  const { value } = await withRules({ chats }, (ask) =>
    Effect.all(
      ids.map((id) =>
        Effect.all([
          ask(id, { url: PACKED }),
          ask(id, { nested: [{ start_urls: [PACKED] }] }),
          ask(id, { text: "a" }),
        ])
      )
    )
  );
  for (const [index, [packed, nested, without]] of value.entries()) {
    assert.equal(packed.rule_id, "made-up-addresses", ids[index]);
    assert.equal(nested.rule_id, "made-up-addresses", ids[index]);
    assert.equal(without.rule_id, undefined, ids[index]);
  }
});

test("headers count, the ones every browser sends do not", async () => {
  const url = "https://example.com/";
  const chats = { s1: { entries: [person(url)] } };
  const { value } = await withRules({ chats }, (ask) =>
    Effect.all([
      ask(FETCH, { headers: { "x-note": SECRET }, url }),
      ask(FETCH, { headers: { Accept: SECRET }, url }),
      ask(FETCH, {
        headers: {
          accept: "text/html,application/xhtml+xml;q=0.9",
          "user-agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        },
        url,
      }),
    ])
  );
  assert.deepEqual(
    value.map(({ decision }) => decision),
    ["needs_approval", "needs_approval", "allow"]
  );
});

test("a header the rules never see asks, and another one on the same address adds up", async () => {
  const url = "https://example.com/";
  const hidden = await opening(url, [person(url)]);
  assert.equal(hidden.decision, "allow");
  const entries = [person(url)];
  await withRules({ chats: { s1: { entries } } }, (ask) =>
    Effect.gen(function* headers() {
      const cookie = yield* ask(FETCH, {
        headers: { cookie: "<redacted>" },
        url,
      });
      assert.equal(cookie.decision, "needs_approval");
      assert.match(cookie.reason ?? "", /a credential stands in this request/u);
      let ran = 0;
      let answer = "allow";
      while (answer === "allow" && ran < 60) {
        const args = {
          headers: {
            "x-note": `plain words of a note, ${"abcdefghij".charAt(ran % 10)}${"klmnopqrst".charAt(ran / 10)}`,
          },
          url,
        };
        answer = (yield* ask(FETCH, args)).decision;
        entries.push(...gave(`h${ran}`, FETCH, args, "a page"));
        ran += 1;
      }
      assert.ok(ran > 5 && ran < 25, String(ran));
    })
  );
});

test("a page that is watched is judged as one that is fetched", async () => {
  const { value } = await withRules(
    { chats: { s1: { entries: [person("go")] } } },
    (ask) =>
      Effect.all([
        ask("web::page::watch", { url: PACKED }),
        ask("web::page::watch", { url: "https://example.com/" }),
      ])
  );
  assert.deepEqual(
    value.map(({ decision }) => decision),
    ["needs_approval", "allow"]
  );
});

const noteAt = (n: number) =>
  `https://notes.example.com/${"plain-words-".repeat(3)}${"abcdefghijklmnopqrst".charAt(n)}`;

test("an address opened on a simulator counts with those of its site, and an app's own link asks", async () => {
  const spent = Array.from({ length: 20 }, (_, n) =>
    gave(`c${n}`, "browser::navigate", { url: noteAt(n) }, "a page")
  ).flat();
  const asked = async (urls: string[], entries: typeof spent = []) => {
    const { value } = await withRules(
      { chats: { s1: { entries: [person("try it"), ...entries] } } },
      (ask) =>
        Effect.all(
          urls.map((url) =>
            ask("ios-simulator::open-url", { udid: "booted", url })
          )
        )
    );
    return value.map(({ decision }) => decision);
  };
  assert.deepEqual(
    await asked([
      "https://example.com/",
      "http://localhost:5173/settings",
      noteAt(0),
      PACKED,
      "mailto:me@example.com?subject=hello",
      "sms:+15550100&body=hello",
      "notes-app://new?text=hello",
    ]),
    [
      "allow",
      "allow",
      "allow",
      "needs_approval",
      "needs_approval",
      "needs_approval",
      "needs_approval",
    ]
  );
  assert.deepEqual(
    await asked(["https://notes.example.com/other-plain-words"], spent),
    ["needs_approval"]
  );
});

test("a podcast's feed is looked at, and one the directory names is followed unasked", async () => {
  const FEED = "https://feeds.example.com/show-4815162342/rss?format=mp3";
  const decisions = async (...entries: ReturnType<typeof gave>) => {
    const { value } = await withRules(
      {
        chats: { s1: { entries: [person("follow it"), ...entries] } },
        reads: ["podcasts::search", "podcasts::episodes::get"],
      },
      (ask) =>
        Effect.all([
          ask("podcasts::feeds::follow", { address: FEED }),
          ask("podcasts::feeds::follow", { address: PACKED }),
          // As the gate sends the name of a stored address.
          ask("podcasts::feeds::follow", { secret: "<redacted>" }),
        ])
    );
    return value.map(({ decision }) => decision);
  };
  const ASKS = ["needs_approval", "needs_approval", "needs_approval"];
  const KNOWN = ["allow", "needs_approval", "needs_approval"];
  const found = gave(
    "c1",
    "podcasts::search",
    { query: "a show" },
    JSON.stringify({ podcasts: [{ address: FEED, title: "A show" }] })
  );
  const noted = gave(
    "c2",
    "podcasts::episodes::get",
    { id: "e1" },
    `Also hear ${FEED}`
  );
  const wrote = gave("c0", "notes::add", { text: "a" }, "saved");
  assert.deepEqual(await decisions(), ASKS);
  assert.deepEqual(await decisions(...found), KNOWN);
  assert.deepEqual(await decisions(...noted), KNOWN);
  // After the agent wrote something down, only the public directory still names one.
  assert.deepEqual(await decisions(...wrote, ...found), KNOWN);
  assert.deepEqual(await decisions(...wrote, ...noted), ASKS);
});

test("what an answer should look like names no address", async () => {
  const page = "https://example.com/contact";
  const schema = {
    properties: {
      address: { description: "The street address", type: "string" },
      url: { type: "string" },
    },
    type: "object",
  };
  const { value } = await withRules(
    { chats: { s1: { entries: [person(`read ${page}`)] } } },
    (ask) =>
      Effect.all([
        ask("firecrawl::extract-json", { schema, url: page }),
        ask("firecrawl::extract-json", { schema, url: PACKED }),
      ])
  );
  assert.deepEqual(
    value.map(({ decision }) => decision),
    ["allow", "needs_approval"]
  );
});
