import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { NotPut, put } from "../src/contracts.ts";
import {
  answered,
  asked,
  CHAT,
  putAs,
  storageSays,
  world,
} from "./stand-ins.ts";
import type { World } from "./stand-ins.ts";

type Said = readonly ReturnType<typeof asked>[];
const said = (at: World, messages: Said, harness = "iii") => {
  at.chats.set(CHAT, { harness, said: messages });
};

const outcome = async (...given: Parameters<typeof putAs>) => {
  const { result } = await putAs(...given);
  if (result._tag === "Success") {
    return "handed on";
  }
  assert.ok(result.failure instanceof NotPut, String(result.failure));
  return result.failure.reason;
};

type Block = ReturnType<typeof block>;
/** A call as it stands in the record. */
const block = (
  function_id: string,
  given: Readonly<
    Record<
      string,
      string | Readonly<Record<string, string | { attachment: string }>>
    >
  >
) => ({
  arguments: given,
  function_id,
  id: "call_1",
  type: "function_call",
});
const written = (made: Block): Said => [
  { message: { content: [made], role: "assistant" } },
];

test.each(["another-harness", "iii-two", "III", ""])(
  "a chat that the harness %j runs is refused",
  async (harness) => {
    const at = world();
    said(at, [asked()], harness);
    assert.equal(await outcome(at), "no_chat");
    assert.deepEqual(at.asked, []);
  }
);

test("a chat that does not say which harness runs it is refused", async () => {
  const at = world();
  at.chats.set(CHAT, { said: [asked()] });
  assert.equal(await outcome(at), "no_chat");
});

test("a chat that does not exist is refused", async () => {
  const at = world();
  at.chats.delete(CHAT);
  assert.equal(await outcome(at), "no_chat");
});

const NOT_ITS_CALL: readonly (readonly [string, Said])[] = [
  ["nothing", []],
  ["a call for another file", [asked("a_2")]],
  ["a call that has its answer", [asked(), answered()]],
  [
    "the same call answered, and another one open",
    [asked(), answered(), asked("a_2", "call_2")],
  ],
  [
    "the person's words only",
    [
      {
        message: {
          content: [
            block(put.id, { from: { attachment: "a_1" } }),
            { text: "outgoing::put a_1", type: "text" },
          ],
          role: "user",
        },
      },
    ],
  ],
  [
    "a call of another function with the same payload",
    written(
      block("agent_call", {
        function: "todoist::tasks::add",
        payload: { from: { attachment: "a_1" } },
      })
    ),
  ],
  [
    "a call whose payload was cut",
    written(block("agent_call", { function: put.id })),
  ],
];

test.each(NOT_ITS_CALL)(
  "a call in the chat's name is refused when its record holds %s",
  async (_what, messages) => {
    const at = world();
    said(at, messages);
    assert.equal(await outcome(at), "no_chat");
    assert.deepEqual(at.asked, []);
    assert.equal(at.objects.size, 0);
  }
);

const ITS_CALL: readonly (readonly [string, Said])[] = [
  ["beside an answered one", [asked(), answered(), asked("a_1", "call_2")]],
  [
    "as a tool of its own",
    written(block("outgoing__put", { from: { attachment: "a_1" } })),
  ],
  ["by its id", written(block(put.id, { from: { attachment: "a_1" } }))],
  [
    "with the payload as text",
    written(
      block("agent_call", {
        function: put.id,
        payload: JSON.stringify({ from: { attachment: "a_1" } }),
      })
    ),
  ],
  [
    "with `from` as text",
    written(
      block("agent_call", {
        function: put.id,
        payload: { from: JSON.stringify({ attachment: "a_1" }) },
      })
    ),
  ],
  [
    "as a tool of its own, with `from` as text",
    written(
      block("outgoing__put", { from: JSON.stringify({ attachment: "a_1" }) })
    ),
  ],
  [
    "with the payload as text, and `from` as text in it",
    written(
      block("agent_call", {
        function: put.id,
        payload: JSON.stringify({
          from: JSON.stringify({ attachment: "a_1" }),
        }),
      })
    ),
  ],
  [
    "with the fields beside the name",
    written(
      block("agent_call", { from: { attachment: "a_1" }, function: put.id })
    ),
  ],
];

test.each(ITS_CALL)(
  "the agent's open call counts %s",
  async (_how, messages) => {
    const at = world();
    said(at, messages);
    assert.equal(await outcome(at), "handed on");
  }
);

test.each(["session::get", "session::messages-tail"])(
  "nothing is handed on while %s does not answer",
  async (away) => {
    const at = world();
    const reason = await outcome(at, {
      options: {
        intercept: ({ functionId }, proceed) =>
          functionId === away
            ? Effect.fail(storageSays(functionId, "TIMEOUT"))
            : proceed,
      },
    });
    assert.equal(reason, "unavailable");
    assert.deepEqual(at.asked, []);
  }
);

/** An item of the record with a field changed, as another version might write it. */
const answer = (
  message: NonNullable<ReturnType<typeof answered>["message"]>
): ReturnType<typeof asked> => ({ message });

test.each([
  ["no id", answer({ content: [], role: "function_result" })],
  [
    "an empty id",
    answer({ content: [], function_call_id: "", role: "function_result" }),
  ],
  ["the id of a call the record does not show", answered("other-1")],
  [
    "a role this version does not know",
    answer({ content: [], function_call_id: "call_1", role: "tool_result" }),
  ],
  ["no message", {}],
])("an answer with %s leaves no call open", async (_what, last) => {
  const at = world();
  said(at, [asked(), last]);
  assert.equal(await outcome(at), "unavailable");
  assert.deepEqual(at.asked, []);
  assert.equal(at.objects.size, 0);
});

test("a call whose id cannot be read leaves no call open", async () => {
  const at = world();
  said(at, [
    asked(),
    { message: { content: [{ type: "function_call" }], role: "assistant" } },
  ]);
  assert.equal(await outcome(at), "unavailable");
});

test("an answer to an older call, from before what is looked at, is no doubt", async () => {
  const at = world();
  said(at, [answered("call_0"), asked()]);
  assert.equal(await outcome(at), "handed on");
});

test("the person's words, a notice and other calls beside it are no doubt", async () => {
  const at = world();
  said(at, [
    { message: { content: [{ text: "Hi", type: "text" }], role: "user" } },
    asked("a_2", "call_0"),
    answered("call_0"),
    { message: { content: [], role: "custom" } },
    asked(),
  ]);
  assert.equal(await outcome(at), "handed on");
});

test("an agent whose call was repaired otherwise is told how to write it", async () => {
  const at = world();
  said(
    at,
    written(
      block("agent_call", {
        function: put.id,
        payload: { form: { attachment: "a_1" } },
      })
    )
  );
  const { result } = await putAs(at);
  assert.ok(result._tag === "Failure");
  assert.match(
    result.failure.message,
    /send "from" as an object and call again, with exactly \{ "from": \{ "attachment": "a_1" \} \}/u
  );
});

test.each([
  ["no id", answer({ content: [], role: "function_result" })],
  [
    "an empty id",
    answer({ content: [], function_call_id: "", role: "function_result" }),
  ],
])(
  "an answer to another call with %s is a doubt about the whole record",
  async (_what, other) => {
    const at = world();
    said(at, [asked("a_2", "call_0"), other, asked()]);
    assert.equal(await outcome(at), "unavailable");
  }
);

test.each([
  ["session::get", { meta: { harness: { name: "iii" } } }],
  ["session::messages-tail", { items: [] }],
])(
  "%s answering in another form is said as that, not as a wait",
  async (changed, form) => {
    const at = world();
    const { result } = await putAs(at, {
      options: {
        intercept: ({ functionId }, proceed) =>
          functionId === changed ? Effect.succeed(form) : proceed,
      },
    });
    assert.ok(result._tag === "Failure");
    assert.match(result.failure.message, /outgoing needs an update/u);
    assert.deepEqual(at.asked, []);
  }
);
