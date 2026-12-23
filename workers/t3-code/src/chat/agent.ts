// T3 Code as an agent in iii's console: what the harness asks of it. The harness keeps the turns,
// the queue and the status; everything the agent says is written by `chat.ts`.
import { Effect } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import { NotFromHarness, NotSent } from "../failures.ts";
import { idFor } from "../ids.ts";
import { settings } from "../settings.ts";
import type { T3Link } from "../t3/link.ts";
import { openProjects } from "../t3/list.ts";
import { T3 } from "../t3/t3.ts";
import { chooseModel, findProject, titleFrom } from "../threads.ts";
import { answerFor, isAsking, isOpen } from "./cards.ts";
import { runOfTurn, stopRun } from "./chat.ts";
import type { Chat } from "./chat.ts";
import { Chats } from "./chats.ts";
import {
  agentModels,
  answerCard,
  cancelTurn,
  chatDeleted,
  describeAgent,
  steerTurn,
  takeTurn,
} from "./contracts.ts";
import { AGENT, isOwnEntry, messageFromChat } from "./ids.ts";
import type { Message } from "./stock.ts";

const HARNESS = "harness";

/** Only the harness hands over turns and answers: anyone else would speak for the person. */
const fromHarness = Effect.gen(function* checkCaller() {
  const invocation = yield* CurrentInvocation;
  if (invocation?.caller?.worker !== HARNESS) {
    return yield* new NotFromHarness({});
  }
});

const wordsOf = (message: Message | undefined) =>
  (message?.content ?? [])
    .flatMap(({ text, type }) =>
      type === "text" && text !== undefined ? [text] : []
    )
    .join("\n");

const STATES = {
  bad_token: "sign_in",
  failing: "soon",
  no_token: "sign_in",
  off: "soon",
  refused: "sign_in",
  unreachable: "soon",
} as const;

const DETAILS = {
  bad_token: "The secret for T3 Code holds no token.",
  failing: "T3 Code has a problem of its own.",
  no_token: "T3 Code's token is missing.",
  off: "No T3 Code is set up on this server.",
  refused: "T3 Code does not take the token any more.",
  unreachable: "T3 Code does not answer.",
} as const;

export const describeLive = implement(describeAgent, () =>
  Effect.gen(function* describeHandler() {
    const t3 = yield* T3;
    const now = yield* t3.state;
    const about = {
      capabilities: { model: true, steer: true, stop: true },
      description: "Coding agents in your projects, in threads of T3 Code",
      id: AGENT,
      name: "T3 Code",
      worker: AGENT,
    };
    return now._tag === "Connected"
      ? { ...about, state: "ready" as const }
      : {
          ...about,
          detail: DETAILS[now.away.reason],
          state: STATES[now.away.reason],
        };
  })
);

export const modelsLive = implement(agentModels, () =>
  Effect.gen(function* modelsHandler() {
    const t3 = yield* T3;
    const link = yield* t3.link;
    const { providers } = yield* link.config;
    const ready = providers.filter(
      ({ enabled, models, status }) =>
        enabled && status === "ready" && models.length > 0
    );
    return {
      models: ready.flatMap(({ instanceId, models }) =>
        models.map(({ name, slug }) => ({
          display_name: name,
          id: slug,
          provider: instanceId,
        }))
      ),
      providers: ready.map(({ displayName, instanceId, models }) => ({
        available: true,
        configured: true,
        default_model:
          (models.find(({ isDefault }) => isDefault === true) ?? models[0])
            ?.slug ?? "",
        display_name: displayName ?? instanceId,
        id: instanceId,
      })),
    };
  }).pipe(
    // Away, the list is empty; `describe` says why.
    Effect.catchTags({
      T3Away: () => Effect.succeed({ models: [], providers: [] }),
      T3Refused: () => Effect.succeed({ models: [], providers: [] }),
    })
  )
);

type Turn = typeof takeTurn.input.Type;

/** The agent and model picked for this message; undefined when the picker named none. */
const picked = ({ model, provider }: Pick<Turn, "model" | "provider">) =>
  (model ?? "") === "" || (provider ?? "") === ""
    ? undefined
    : { model: model ?? "", provider: provider ?? "" };

/** The project of a new chat: the one of its folder, else the set one, else the only one. */
const projectFor = (cwd: string | null | undefined) =>
  Effect.gen(function* choosing() {
    const t3 = yield* T3;
    const list = yield* t3.list;
    const open = openProjects(list);
    const { project } = yield* settings.get;
    const here = open.find(({ workspaceRoot }) => workspaceRoot === cwd);
    if (here !== undefined) {
      return here;
    }
    const [only] = open;
    return open.length === 1 && only !== undefined && project === ""
      ? only
      : yield* findProject(list, project);
  });

/** Starts the thread of a chat a person began in the console. */
const startThread = (chat: Chat, link: T3Link, turn: Turn, entryId: string) =>
  Effect.gen(function* starting() {
    const text = wordsOf(turn.message);
    const project = yield* projectFor(turn.cwd);
    const chosen = yield* chooseModel(project, picked(turn) ?? {});
    yield* link.launch({
      commandId: idFor("chat", chat.sessionId),
      generateTitle: true,
      initialMessage: {
        attachments: [],
        messageId: messageFromChat(entryId),
        text,
      },
      interactionMode: "default",
      modelSelection: chosen,
      projectId: project.id,
      runtimeMode: "full-access",
      threadId: chat.threadId,
      title: titleFrom(text),
      workspaceStrategy: { type: "root" },
    });
  });

const passOn = (
  chat: Chat,
  link: T3Link,
  given: Pick<Turn, "message" | "model" | "provider">,
  entryId: string
) => {
  const command = {
    attachments: [] as const,
    commandId: idFor("message", entryId),
    createdBy: "user",
    creationSource: "server",
    deliveryIntent: "auto",
    dispatchMode: { type: "start_immediately" },
    messageId: messageFromChat(entryId),
    text: wordsOf(given.message),
    threadId: chat.threadId,
    type: "message.dispatch",
  } as const;
  const pick = picked(given);
  return link.dispatch(
    pick === undefined
      ? command
      : {
          ...command,
          modelSelection: { instanceId: pick.provider, model: pick.model },
        }
  );
};

export const turnLive = implement(takeTurn, (turn) =>
  Effect.gen(function* turnHandler() {
    yield* fromHarness;
    const log = yield* EvlogLogger;
    const t3 = yield* T3;
    const chats = yield* Chats;
    const link = yield* t3.link;
    const chat = chats.chatOf(turn.session_id);
    const entryId = turn.user_entry_id ?? "";
    log.set({ chat: { own: isOwnEntry(entryId), thread: chat.threadId } });
    if (isOwnEntry(entryId)) {
      // The turn this worker asked for, for a run T3 has already.
      const runId = chat.asked.get(entryId);
      chat.asked.delete(entryId);
      chat.turn =
        runId === undefined
          ? { id: turn.turn_id }
          : { id: turn.turn_id, runId };
      return { accepted: true };
    }
    // After a stop nothing goes on by itself: what still waited in iii's queue is not sent on.
    // A message written after the stop is a new one.
    if ((turn.message?.timestamp ?? 0) < (chat.stoppedAt ?? 0)) {
      return yield* new NotSent({});
    }
    const list = yield* t3.list;
    chat.turn = { entryId, id: turn.turn_id };
    yield* (
      list.threads.has(chat.threadId)
        ? passOn(chat, link, turn, entryId)
        : startThread(chat, link, turn, entryId)
    ).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          chat.turn = undefined;
        })
      )
    );
    yield* chats.follow(chat, link);
    return { accepted: true };
  })
);

export const steerLive = implement(steerTurn, (given) =>
  Effect.gen(function* steerHandler() {
    yield* fromHarness;
    const t3 = yield* T3;
    const chats = yield* Chats;
    const chat = chats.chatOf(given.session_id);
    const { turn, view } = chat;
    const run =
      turn?.id === given.turn_id && view !== undefined
        ? runOfTurn(view, turn)
        : undefined;
    if (view?.steers !== true || run?.status !== "running") {
      // iii keeps it in its own queue and sends it when the run is over.
      return { accepted: false, reason: "The agent takes it after this run." };
    }
    const link = yield* t3.link;
    yield* passOn(chat, link, given, given.user_entry_id);
    return { accepted: true };
  })
);

export const cancelLive = implement(cancelTurn, ({ session_id, turn_id }) =>
  Effect.gen(function* cancelHandler() {
    yield* fromHarness;
    const t3 = yield* T3;
    const chats = yield* Chats;
    const link = yield* t3.link;
    const cancelling = yield* stopRun(chats.chatOf(session_id), link, turn_id);
    return { cancelling };
  })
);

export const answerLive = implement(answerCard, (given) =>
  Effect.gen(function* answerHandler() {
    yield* fromHarness;
    const t3 = yield* T3;
    const chats = yield* Chats;
    const { cards, threadId, view } = chats.chatOf(given.session_id);
    const item = [...(view?.items.values() ?? [])].find(
      (one) =>
        isAsking(one) &&
        isOpen(one) &&
        cards.get(one.requestId) === given.question_id
    );
    if (item === undefined || !isAsking(item)) {
      return { delivered: false };
    }
    const link = yield* t3.link;
    const command = {
      commandId: idFor("answer", given.question_id),
      requestId: item.requestId,
      threadId,
    };
    yield* link.dispatch(
      given.dismissed && item.type === "user_input_request"
        ? { ...command, type: "thread.user-input.dismiss" }
        : {
            ...command,
            ...answerFor(item, given.answers),
            type: "runtime-request.respond",
          }
    );
    return { delivered: true };
  })
);

export const chatDeletedLive = implement(chatDeleted, ({ output }) =>
  Effect.gen(function* deletedHandler() {
    const chats = yield* Chats;
    yield* chats.forget(output.session_id);
    return {};
  })
);
