import assert from "node:assert/strict";

import { Effect, Option } from "effect";
import type { Schema } from "effect";
import { CallFailed } from "iii-effect/contract";
import { test } from "vitest";

import { NotPut, put } from "../src/contracts.ts";
import type { From } from "../src/contracts.ts";
import { readNote, sha256 } from "../src/note.ts";
import {
  answered,
  asked,
  BEGAN,
  called,
  CHAT,
  DOWNLOADED,
  entry,
  OTHER_CHAT,
  PICTURE,
  putAs,
  tabOf,
  world,
} from "./stand-ins.ts";
import type { Entry, World } from "./stand-ins.ts";

const START = "browser::sessions::start";
const picture: From = { screenshot: { tab: "b7" } };
const download: From = { download: { guid: "0f8e-1", tab: "b7" } };

/** The agent opened the tab `b7`: its call at 2 s, the tab made at 2.5 s, the answer at 3 s. */
const opened = (tab = "b7", at = 2000, id = "call_open") => [
  called(id, START, { url: "https://example.org/plan" }, at),
  answered(
    id,
    { session_id: tab, url: "https://example.org/plan" },
    at + 1000,
    START
  ),
];

/** The agent's call of this function for `from`, open. */
const asks = (from: From) => called("call_put", put.id, { from }, 9000);

/** Calls of another function with their answers, one after the other. */
const otherSteps = (count: number, from: number) =>
  Array.from({ length: count }, (_, index) => [
    called(`call_${from}_${index}`, "todoist::tasks::list", {}, from + index),
    answered(`call_${from}_${index}`, {}, from + index),
  ]).flat();

const chatWith = (
  from: From,
  steps: readonly Entry[] = opened(),
  since = BEGAN
): World => {
  const at = world([]);
  at.chats.set(CHAT, { harness: "iii", said: [...steps, asks(from)], since });
  return at;
};

const handedOn = async (at: World, from: From) => {
  const { result } = await putAs(at, { from });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { key, ...answer } = result.success;
  const object = at.objects.get(key);
  assert.ok(object);
  return {
    answer,
    bytes: object.bytes,
    note: Option.getOrThrow(readNote(object.metadata)),
  };
};

const refused = async (
  at: World,
  from: From,
  options?: NonNullable<Parameters<typeof putAs>[1]>["options"]
) => {
  const { result } = await putAs(
    at,
    options === undefined ? { from } : { from, options }
  );
  assert.ok(result._tag === "Failure", "it was handed on");
  assert.ok(result.failure instanceof NotPut, String(result.failure));
  assert.equal(at.objects.size, 0);
  return result.failure.reason;
};

test("a new picture of a tab the agent opened is handed on, with page and time", async () => {
  const { answer, bytes, note } = await handedOn(chatWith(picture), picture);
  assert.equal(answer.sha256, sha256(PICTURE));
  assert.equal(sha256(bytes), sha256(PICTURE));
  assert.match(answer.filename, /^example\.org [-0-9T]{19}Z\.jpg$/u);
  assert.equal(note.source, "screenshot");
  assert.equal(note.mime, "image/jpeg");
  assert.equal(note.page, "example.org/plan");
  assert.ok(Math.abs(Date.parse(note.at) - Date.now()) < 60_000, note.at);
});

test("a file downloaded in a tab the agent opened is handed on, with where it came from", async () => {
  const { answer, note } = await handedOn(chatWith(download), download);
  assert.deepEqual(answer, {
    filename: "plan.pdf",
    sha256: sha256(DOWNLOADED),
    size: DOWNLOADED.byteLength,
  });
  assert.equal(note.source, "download");
  assert.equal(note.page, "files.example.org/plan.pdf");
  assert.equal(note.mime, "application/octet-stream");
  assert.equal(note.at, new Date(BEGAN + 2700).toISOString());
});

/** Why both sources of a tab refuse. */
const ofBoth = async (why: (from: From) => Promise<string>) =>
  await Promise.all([why(picture), why(download)]);

const NOT_ITS_TAB: readonly (readonly [string, readonly Entry[]])[] = [
  ["nothing about the tab", []],
  ["the opening of another tab", opened("b6")],
  [
    "the tab's number in an answer of another function",
    [
      called("call_nav", "browser::navigate", { session_id: "b7" }, 2000),
      answered("call_nav", { session_id: "b7" }, 3000, "browser::navigate"),
    ],
  ],
  [
    "the opening of a tab that was cut off",
    [
      called("call_open", START, {}, 2000),
      answered("call_open", null, 3000, START),
    ],
  ],
  [
    "an opening that failed",
    [
      called("call_open", START, {}, 2000),
      answered("call_open", { message: "no" }, 3000, START),
    ],
  ],
  // The browser lost its list and counts from the start again.
  ["an older tab of the same number", opened("b7", 100)],
  ["a younger tab of the same number", opened("b7", 5000)],
  [
    "the person's words about it",
    [
      entry(
        {
          content: [{ text: `${START} answered b7`, type: "text" }],
          role: "user",
        },
        2000
      ),
    ],
  ],
];

test.each(NOT_ITS_TAB)(
  "a tab is not the chat's when its record holds %s",
  async (_what, steps) => {
    const reasons = await ofBoth(
      async (from) => await refused(chatWith(from, steps), from)
    );
    assert.deepEqual(reasons, ["not_its_tab", "not_its_tab"]);
  }
);

test("a fork does not have the first chat's tabs", async () => {
  // The record has the old steps, and began after them.
  const at = chatWith(picture, opened(), BEGAN + 4000);
  assert.equal(await refused(at, picture), "not_its_tab");
});

test("another chat's tab is refused, and named by nobody", async () => {
  const at = chatWith(picture, []);
  at.chats.set(OTHER_CHAT, { harness: "iii", said: opened() });
  assert.equal(await refused(at, picture), "not_its_tab");
});

/** The agent's call of `name` where each function is a tool of its own. */
const calledAsTool = (name: string, given: Schema.Json) =>
  entry(
    {
      content: [
        {
          arguments: given,
          function_id: name,
          id: "call_open",
          type: "function_call",
        },
      ],
      role: "assistant",
    },
    2000
  );

test("a tool that only names the opening among its arguments did not open the tab", async () => {
  const at = chatWith(picture, [
    calledAsTool("fp__pipe", { function: START, payload: {} }),
    answered("call_open", { session_id: "b7" }, 3000, "fp::pipe"),
  ]);
  assert.equal(await refused(at, picture), "not_its_tab");
});

test("the opening counts where it is a tool of its own", async () => {
  const at = chatWith(picture, [
    calledAsTool("browser__sessions__start", {
      url: "https://example.org/plan",
    }),
    answered("call_open", { session_id: "b7" }, 3000, START),
  ]);
  await handedOn(at, picture);
});

test("an answer that does not say what was called is no opening", async () => {
  const [asking, answer] = opened();
  assert.ok(asking && answer?.message);
  const { function_id: _of, ...message } = answer.message;
  const at = chatWith(picture, [asking, { ...answer, message }]);
  assert.equal(await refused(at, picture), "not_its_tab");
});

test("one of several tabs opened in one step is found", async () => {
  const [first] = opened("b6", 2000, "call_a");
  const [second] = opened("b7", 2000, "call_b");
  assert.ok(first?.message && second?.message);
  const both: Entry = {
    ...first,
    message: {
      ...first.message,
      content: [
        ...(first.message.content ?? []),
        ...(second.message.content ?? []),
      ],
    },
  };
  const steps = [
    both,
    answered("call_a", { session_id: "b6" }, 2600, START),
    answered("call_b", { session_id: "b7" }, 3000, START),
  ];
  await handedOn(chatWith(picture, steps), picture);
});

test("what the agent said while its opening waited for a yes does not hide it", async () => {
  const [asking, answer] = opened();
  assert.ok(asking && answer);
  const said = entry(
    { content: [{ text: "Waiting.", type: "text" }], role: "assistant" },
    2200
  );
  await handedOn(chatWith(picture, [asking, said, answer]), picture);
});

test("a step in a form nobody knows, after the opening, refuses", async () => {
  const strange = entry(
    { content: [{ type: "function_call" }], role: "assistant" },
    3500
  );
  const at = chatWith(picture, [
    ...opened(),
    strange,
    // Enough after it that only the search for the opening meets it.
    ...otherSteps(5, 4000),
  ]);
  assert.equal(await refused(at, picture), "unavailable");
});

test("a picture over the limit is refused", async () => {
  const at = chatWith(picture);
  const limits = { maxFileMb: 0 };
  const { result } = await putAs(at, { from: picture, limits });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NotPut);
  assert.equal(result.failure.reason, "too_large");
});

test("a missing browser is said as that", async () => {
  const { result } = await putAs(chatWith(picture), {
    from: picture,
    options: {
      intercept: ({ functionId }, proceed) =>
        functionId === "browser::sessions::list"
          ? Effect.fail(
              new CallFailed({
                code: "function_not_found",
                functionId,
                message: "no such function",
              })
            )
          : proceed,
    },
  });
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /is not running/u);
});

test("a tab opened long ago is found page by page, and no further than needed", async () => {
  const at = chatWith(picture, [
    ...otherSteps(200, 0),
    ...opened(),
    ...otherSteps(100, 4000),
  ]);
  await handedOn(at, picture);
  // One for the call itself, and two for the 202 entries after the opening.
  assert.equal(at.pages, 3);
});

test("a tab from before what is searched is refused in words that help", async () => {
  const at = chatWith(picture, [
    ...opened(),
    ...Array.from({ length: 20_100 }, () =>
      entry({ content: [{ text: "Go on.", type: "text" }], role: "user" }, 5000)
    ),
  ]);
  const { result } = await putAs(at, { from: picture });
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /in a new tab/u);
});

test.each([
  ["took it back", { agents: "read" }],
  ["closed it to agents", { agents: "no" }],
  ["handed it over", { agents_changed: true }],
  ["did something this version does not know", { agents: "lent" }],
])("a tab is refused when the person %s", async (_what, now) => {
  const reasons = await ofBoth(async (from) => {
    const at = chatWith(from);
    at.browser.tabs = [tabOf(now)];
    return await refused(at, from);
  });
  assert.deepEqual(reasons, ["not_its_tab", "not_its_tab"]);
});

test.each(["agents", "agents_changed", "handoffs"] as const)(
  "a browser that does not say %s hands nothing on",
  async (missing) => {
    const at = chatWith(picture);
    const { [missing]: _left, ...tab } = tabOf();
    at.browser.tabs = [tab];
    assert.equal(await refused(at, picture), "unavailable");
  }
);

test.each([
  ["took the tab over", tabOf({ agents: "read" }), "not_its_tab"],
  ["took it and gave it back", tabOf({ agents_changed: true }), "not_its_tab"],
  ["is asked to sign in", tabOf({ handoffs: [{}] }), "unavailable"],
  ["closed it", undefined, "not_found"],
  [
    "closed it, and another has its number",
    tabOf({ created_ms: BEGAN + 9500 }),
    "changed",
  ],
])(
  "what was read is dropped when the person %s meanwhile",
  async (_what, now, reason) => {
    const reasons = await ofBoth(async (from) => {
      const at = chatWith(from);
      at.onRead = () => {
        at.browser.tabs = now === undefined ? [] : [now];
      };
      return await refused(at, from);
    });
    assert.deepEqual(reasons, [reason, reason]);
  }
);

test("a tab that waits for the person is not looked at", async () => {
  let reads = 0;
  const reasons = await ofBoth(async (from) => {
    const at = chatWith(from);
    at.browser.tabs = [tabOf({ handoffs: [{ instructions: "Sign in" }] })];
    at.onRead = () => {
      reads += 1;
    };
    return await refused(at, from);
  });
  assert.deepEqual(reasons, ["unavailable", "unavailable"]);
  assert.equal(reads, 0);
});

const ELSEWHERE = "https://mail.example.org/inbox";

test("a picture is dropped when the page changed before, while or after it was taken", async () => {
  const before = chatWith(picture);
  before.browser.tabs = [tabOf({ url: ELSEWHERE })];
  before.onRead = () => {
    before.browser.tabs = [tabOf()];
  };
  assert.equal(await refused(before, picture), "changed");

  const during = chatWith(picture);
  during.browser.picture = { mime: "image/jpeg", url: ELSEWHERE };
  assert.equal(await refused(during, picture), "changed");

  const after = chatWith(picture);
  after.onRead = () => {
    after.browser.tabs = [tabOf({ url: ELSEWHERE })];
  };
  assert.equal(await refused(after, picture), "changed");
});

test("another place on the same page is the same page", async () => {
  const at = chatWith(picture);
  at.onRead = () => {
    at.browser.tabs = [tabOf({ url: "https://example.org/plan?key=2#end" })];
  };
  await handedOn(at, picture);
});

test.each([
  "about:blank",
  "chrome-error://chromewebdata/",
  "data:text/html,hi",
])("a picture of %s has no page to show the person", async (url) => {
  const at = chatWith(picture);
  at.browser.picture = { mime: "image/jpeg", url };
  at.browser.tabs = [tabOf({ url })];
  assert.equal(await refused(at, picture), "no_page");
});

test("a download a page made itself has the page's host, and one from nowhere is refused", async () => {
  const at = chatWith(download);
  const [file] = at.browser.downloads;
  assert.ok(file);
  at.browser.downloads = [{ ...file, url: "blob:https://example.org/1b2c" }];
  const { note } = await handedOn(at, download);
  assert.equal(note.page, "example.org/");

  const nowhere = chatWith(download);
  nowhere.browser.downloads = [{ ...file, url: "data:text/csv,a" }];
  assert.equal(await refused(nowhere, download), "no_page");
});

const [COMPLETE] = world().browser.downloads;

test.each([
  ["missing", [], "not_found"],
  ["another one", [{ ...COMPLETE, guid: "0f8e-2" }], "not_found"],
  ["unfinished", [{ ...COMPLETE, state: "in_progress" }], "not_found"],
  ["of another size", [{ ...COMPLETE, received_bytes: 5 }], "changed"],
] as const)(
  "a download that is %s is refused",
  async (_what, listed, reason) => {
    const at = chatWith(download);
    at.browser.downloads = listed.map((each) => ({
      file_name: "plan.pdf",
      guid: "0f8e-1",
      received_bytes: DOWNLOADED.byteLength,
      started_ms: BEGAN,
      state: "completed",
      url: "https://example.org/plan.pdf",
      ...each,
    }));
    assert.equal(await refused(at, download), reason);
  }
);

test("a download over the limit is refused before it is read", async () => {
  const at = chatWith(download);
  const [file] = at.browser.downloads;
  assert.ok(file);
  at.browser.downloads = [{ ...file, received_bytes: 3 * 1_048_576 }];
  let read = false;
  at.onRead = () => {
    read = true;
  };
  assert.equal(await refused(at, download), "too_large");
  assert.equal(read, false);
});

test("a download larger than the browser hands out is refused as that", async () => {
  const at = chatWith(download);
  const [file] = at.browser.downloads;
  assert.ok(file);
  at.browser.downloads = [{ ...file, received_bytes: 26 * 1_048_576 }];
  const { result } = await putAs(at, {
    from: download,
    limits: { maxBucketMb: 100, maxChatMb: 100, maxFileMb: 45 },
  });
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /browser hands out/u);
});

test("a picture of a kind nobody knows is not handed on", async () => {
  const at = chatWith(picture);
  at.browser.picture = { mime: "image/svg+xml", url: tabOf().url };
  assert.equal(await refused(at, picture), "unavailable");
});

test.each(["function_not_found", "invocation_failed", "TIMEOUT"])(
  "the browser's own words stay out when it fails with %s",
  async (code) => {
    const at = chatWith(picture);
    const { events, result } = await putAs(at, {
      from: picture,
      options: {
        intercept: ({ functionId }, proceed) =>
          functionId === "browser::screenshot"
            ? Effect.fail(
                new CallFailed({
                  code,
                  functionId,
                  message: "session 'b7', titled \"My salary\"",
                })
              )
            : proceed,
      },
    });
    assert.ok(result._tag === "Failure");
    assert.equal(at.objects.size, 0);
    const said = `${result.failure.message}${JSON.stringify(events)}`;
    assert.equal(said.includes("salary"), false);
  }
);

test.each([{ screenshot: { tab: "b6" } }, { attachment: "a_1" }, download])(
  "a call for a picture of b7 does not count for %j",
  async (from) => {
    assert.equal(await refused(chatWith(picture), from), "no_chat");
  }
);

test("a call for an attachment does not count for a picture", async () => {
  const at = world();
  at.chats.set(CHAT, { harness: "iii", said: [...opened(), asked()] });
  assert.equal(await refused(at, picture), "no_chat");
});

test("the agent's call counts with its tab written as text", async () => {
  const at = world([]);
  at.chats.set(CHAT, {
    harness: "iii",
    said: [
      ...opened(),
      called(
        "call_put",
        put.id,
        JSON.stringify({ from: { screenshot: JSON.stringify({ tab: "b7" }) } }),
        9000
      ),
    ],
  });
  await handedOn(at, picture);
});
