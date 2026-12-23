// How a part of a T3 thread reads in iii's chat. Tool calls take the form the harness writes its
// own in, so the console draws them as it draws iii's.
import type { Schema } from "effect";

import { FROM_III } from "../ids.ts";
import type { ModelChoice } from "../t3/wire.ts";
import {
  AGENT,
  entryFromChat,
  entryOf,
  entryOfCard,
  entryOfKey,
  messageKey,
} from "./ids.ts";
import type { Content, Message } from "./stock.ts";
import type { Item } from "./thread.ts";

export interface Entry {
  readonly id: string;
  readonly message: Message;
}

const CLIPPED = 4000;
const ASK = "harness::ask";

/** T3's words come from its machine, where every agent can make them as long as it likes. */
const LONGEST = 100_000;
const SHORT = 200;

const cut = (most: number) => (words: string) =>
  words.length > most ? `${words.slice(0, most)}\n…` : words;
const clip = cut(CLIPPED);
const whole = cut(LONGEST);

/** One line, such as a title or a file's name. */
export const line = (words: string) =>
  words.length > SHORT ? `${words.slice(0, SHORT - 1)}…` : words;

export const says = (text: string): readonly Content[] => [
  { text, type: "text" },
];

/** A line about the chat itself, not a message of anybody's. */
export const notice = (message: string, timestamp: number): Message => ({
  content: says(message),
  custom_type: "notice",
  details: { message, reason: "info" },
  role: "custom",
  timestamp,
});

const answer = (
  content: readonly Content[],
  timestamp: number,
  streaming = false
): Message => ({
  agent: AGENT,
  content,
  role: "assistant",
  stop_reason: "end",
  streaming,
  timestamp,
});

const RUNNING = new Set(["idle", "pending", "running", "waiting"]);

interface Tool {
  readonly about: string;
  readonly name: string;
  readonly payload: NonNullable<Content["arguments"]>;
  readonly result: string;
}

type Of<Type extends Item["type"]> = Extract<Item, { readonly type: Type }>;

/** How each kind of work reads as a tool call; the other kinds of item are none. */
const TOOLS = {
  command_execution: (item: Of<"command_execution">): Tool => ({
    about: line(item.description ?? item.title ?? "Run a command"),
    name: "Shell",
    payload: { command: clip(item.input) },
    result: item.exitCode === undefined ? "" : `Exit code ${item.exitCode}`,
  }),
  dynamic_tool: (item: Of<"dynamic_tool">): Tool => ({
    about: line(item.title ?? item.toolName ?? "Use a tool"),
    name: line(item.toolName ?? "Tool"),
    payload: { input: clip(JSON.stringify(item.input)) },
    result: "",
  }),
  file_change: (item: Of<"file_change">): Tool => ({
    about: line(`${item.operation ?? "change"} ${item.fileName}`),
    name: "Edit",
    payload: { file: clip(item.fileName) },
    result: "",
  }),
  file_search: (item: Of<"file_search">): Tool => ({
    about: line(item.pattern ?? item.title ?? "Search files"),
    name: "Search",
    payload: { pattern: clip(item.pattern ?? "") },
    result: "",
  }),
  subagent: (item: Of<"subagent">): Tool => ({
    about: line(item.title ?? "Sub-agent"),
    name: "Agent",
    payload: { prompt: clip(item.prompt) },
    result: clip(item.result ?? ""),
  }),
  web_search: (item: Of<"web_search">): Tool => {
    const searched = clip((item.patterns ?? []).join(", "));
    return {
      about: line(searched) || "Search the web",
      name: "WebSearch",
      payload: { query: searched },
      result: "",
    };
  },
};

const toolEntries = (item: Item, tool: Tool, at: number): readonly Entry[] => {
  const called = entryOf(item.id, "id");
  const name = `${AGENT}::${tool.name.replaceAll(/[^\w-]+/gu, "-")}`;
  const call: Entry = {
    id: entryOf(item.id),
    message: answer(
      [
        {
          arguments: {
            description: tool.about,
            function: name,
            payload: tool.payload,
          },
          function_id: "agent_call",
          id: called,
          type: "function_call",
        },
      ],
      at
    ),
  };
  if (RUNNING.has(item.status)) {
    return [call];
  }
  const result: Entry = {
    id: entryOf(item.id, "result"),
    message: {
      content: says(tool.result || item.status),
      details: null,
      function_call_id: called,
      function_id: name,
      is_error: item.status === "failed",
      role: "function_result",
      timestamp: at,
    },
  };
  return [call, result];
};

const TICKED = new Map([
  ["completed", "[x]"],
  ["running", "[ ] →"],
]);

/** Whether the person wrote it: not an agent, a schedule, a guest, T3 itself or a caller in iii. */
const isPersons = (item: Extract<Item, { readonly type: "user_message" }>) =>
  item.createdBy === "user" &&
  item.scheduledTaskId === undefined &&
  item.senderThreadId === undefined &&
  (item.context?.guest ?? undefined) === undefined &&
  !item.messageId.startsWith(FROM_III);

/**
 * A message in the thread. One the person wrote in iii keeps the entry it has there, so it adds
 * nothing to the chat it was written in and stands in a copy that is made again.
 */
const written = (
  item: Extract<Item, { readonly type: "user_message" }>,
  at: number
): readonly Entry[] => {
  const own = entryFromChat(item.messageId);
  return [
    {
      id: own ?? entryOfKey(messageKey(item.messageId)),
      message:
        own !== undefined || isPersons(item)
          ? { content: says(whole(item.text)), role: "user", timestamp: at }
          : notice(clip(item.text), at),
    },
  ];
};

const partsOf = (item: Item): readonly Entry[] => {
  const at = Date.parse(item.updatedAt);
  const one = (message: Message): readonly Entry[] => [
    { id: entryOf(item.id), message },
  ];
  switch (item.type) {
    case "user_message": {
      return written(item, at);
    }
    case "assistant_message": {
      return item.text === ""
        ? []
        : one(answer(says(whole(item.text)), at, item.streaming));
    }
    case "reasoning": {
      return item.text === ""
        ? []
        : one(
            answer(
              [{ text: whole(item.text), type: "thinking" }],
              at,
              item.streaming
            )
          );
    }
    case "proposed_plan": {
      return one(answer(says(whole(item.markdown)), at, item.streaming));
    }
    case "todo_list": {
      const steps = item.steps.map(
        (step) => `- ${TICKED.get(step.status) ?? "[ ]"} ${step.text}`
      );
      return one(answer(says(whole(steps.join("\n"))), at));
    }
    case "system_notice": {
      return one(notice(clip(item.message), at));
    }
    case "error": {
      return one(notice(clip(item.failure.message), at));
    }
    case "command_execution": {
      if (item.providerTurnId === null) {
        return [];
      }
      return toolEntries(item, TOOLS.command_execution(item), at);
    }
    case "dynamic_tool": {
      return toolEntries(item, TOOLS.dynamic_tool(item), at);
    }
    case "file_change": {
      return toolEntries(item, TOOLS.file_change(item), at);
    }
    case "file_search": {
      return toolEntries(item, TOOLS.file_search(item), at);
    }
    case "subagent": {
      return toolEntries(item, TOOLS.subagent(item), at);
    }
    case "web_search": {
      return toolEntries(item, TOOLS.web_search(item), at);
    }
    // A question becomes a card (`cards.ts`).
    case "approval_request":
    case "user_input_request": {
      return [];
    }
    default: {
      return item satisfies never;
    }
  }
};

/**
 * The entry as said by `model`: the console goes on with what the last answer names. iii takes no
 * answer without both fields.
 */
const saidBy =
  (model: ModelChoice | undefined) =>
  (entry: Entry): Entry =>
    entry.message.role === "assistant"
      ? {
          ...entry,
          message: {
            ...entry.message,
            model: model?.model ?? "",
            provider: model?.instanceId ?? "",
          },
        }
      : entry;

/**
 * iii's console draws a message as Markdown and fetches its pictures by itself, from any address the
 * person's browser reaches. With a space after the mark a picture of T3's is a link, which only a
 * click follows; code reads the same with it.
 */
const withoutPictures = ({ id, message }: Entry): Entry => ({
  id,
  message: {
    ...message,
    content: message.content.map((part) =>
      part.text === undefined
        ? part
        : { ...part, text: part.text.replaceAll("![", "! [") }
    ),
  },
});

/** What the chat shows for `item`, said by `model`; nothing for what only T3 can show. */
export const entriesFor = (item: Item, model?: ModelChoice): readonly Entry[] =>
  partsOf(item).map((entry) => withoutPictures(saidBy(model)(entry)));

/**
 * A question card in the conversation. iii's chat draws it from a `harness::ask` call and the
 * result `card`, what the harness answered when it was opened, under the entry id it expects.
 */
export const cardEntries = (
  given: {
    readonly card: Schema.Json;
    readonly id: string;
    readonly model: ModelChoice | undefined;
    readonly questions: Schema.Json;
    readonly turnId: string;
  },
  timestamp: number
): readonly Entry[] => {
  const entries: readonly Entry[] = [
    {
      id: entryOf(given.id, "ask"),
      message: {
        ...answer(
          [
            {
              arguments: { questions: given.questions },
              function_id: ASK,
              id: given.id,
              type: "function_call",
            },
          ],
          timestamp
        ),
        stop_reason: "function_call",
      },
    },
    {
      id: entryOfCard(given.turnId, given.id),
      message: {
        content: says("Waits for an answer, here or in T3 Code."),
        details: given.card,
        function_call_id: given.id,
        function_id: ASK,
        is_error: false,
        role: "function_result",
        timestamp,
      },
    },
  ];
  return entries.map(saidBy(given.model));
};
