// T3 Code as an agent in iii's console: what the harness asks of it. The harness keeps the turns,
// the queue and the status; everything the agent says is written by `chat.ts`.
import { Effect } from "effect";
import {
  call,
  CurrentInvocation,
  EvlogLogger,
  implement,
  saidOnce,
} from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import { NotFromHarness } from "../failures.ts";
import type { NoModelChosen, NoSuchProject } from "../failures.ts";
import { idFor } from "../ids.ts";
import { settings } from "../settings.ts";
import { T3Unanswered } from "../t3/failures.ts";
import type { T3Away, T3Refused } from "../t3/failures.ts";
import { BROKE } from "../t3/link.ts";
import type { T3Link } from "../t3/link.ts";
import { openProjects } from "../t3/list.ts";
import type { T3List } from "../t3/list.ts";
import { T3 } from "../t3/t3.ts";
import type { Command, ModelChoice } from "../t3/wire.ts";
import { chooseModel, findProject, titleFrom } from "../threads.ts";
import { questionOf } from "./asking.ts";
import { answerFor } from "./cards.ts";
import { hasEntry, runOfTurn, say, takeUp } from "./chat.ts";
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
  turnEnded,
} from "./contracts.ts";
import { AGENT, entryOf, isOwnEntry, messageFromChat } from "./ids.ts";
import { fateOf, keepFate } from "./record.ts";
import { chatAbout } from "./stock.ts";
import type { Message } from "./stock.ts";
import {
  applyStop,
  NOT_SENT,
  rememberStop,
  stopFirst,
  stopNow,
} from "./stop.ts";
import { modelKey, toldIn } from "./told.ts";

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

/** What broke off while T3 took it may have been taken: nobody may be told that it was not. */
const maybeTaken = <A, R>(
  sending: Effect.Effect<A, T3Away | T3Refused, R>,
  entryId: string
) =>
  sending.pipe(
    Effect.mapError((failure) =>
      (failure._tag === "T3Away" && failure.reason === "unreachable") ||
      (failure._tag === "T3Refused" && failure.refusal === BROKE)
        ? new T3Unanswered({ request_id: entryId })
        : failure
    )
  );

/** Starts the thread of a chat a person began in the console. */
const startThread = (chat: Chat, link: T3Link, turn: Turn, entryId: string) =>
  Effect.gen(function* starting() {
    const text = wordsOf(turn.message);
    const project = yield* projectFor(turn.cwd);
    const chosen = yield* chooseModel(project, picked(turn) ?? {});
    const launch = link.launch({
      // Of this message: another one must not be answered with the thread this one began.
      commandId: idFor("chat", chat.sessionId, entryId),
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
    yield* maybeTaken(launch, entryId);
    // The next message goes to the thread, though T3's list may not have it yet. T3 has this one
    // whether or not that can be written down.
    yield* keepFate(chat.sessionId, "shown").pipe(
      saidOnce("writing down a new chat of T3 Code")
    );
  });

const passOn = (
  chat: Chat,
  link: T3Link,
  message: Message | undefined,
  entryId: string,
  modelSelection?: ModelChoice
) =>
  link.dispatch({
    attachments: [] as const,
    commandId: idFor("message", entryId),
    createdBy: "user",
    creationSource: "web",
    deliveryIntent: "auto",
    dispatchMode: { type: "start_immediately" },
    messageId: messageFromChat(entryId),
    text: wordsOf(message),
    threadId: chat.threadId,
    type: "message.dispatch",
    ...(modelSelection === undefined ? undefined : { modelSelection }),
  });

/**
 * The agent and model the person changed the thread to in the console. It names one with every
 * message, so only one that is neither the thread's own nor the last one the chat was given is a
 * choice, and only in a message written after the chat was given that one. Without a choice the
 * thread goes on as it is, with its options.
 */
const changedModel = (chat: Chat, list: T3List, turn: Turn) =>
  Effect.gen(function* comparing() {
    const pick = picked(turn);
    if (pick === undefined) {
      return;
    }
    const chosen = { instanceId: pick.provider, model: pick.model };
    const about = yield* call(chatAbout, { session_id: chat.sessionId });
    const { model: told, modelAt } = toldIn(about?.meta.metadata);
    const own = list.threads.get(chat.threadId)?.modelSelection;
    const key = modelKey(chosen);
    return told === undefined ||
      told === key ||
      (turn.message?.timestamp ?? 0) < modelAt ||
      (own !== undefined && modelKey(own) === key)
      ? undefined
      : chosen;
  });

type NotTaken =
  | CallFailed
  | NoModelChosen
  | NoSuchProject
  | T3Away
  | T3Refused
  | T3Unanswered;

/** Why a message did not reach T3, in words for the person who wrote it. */
const whyNot = (failure: NotTaken) => {
  switch (failure._tag) {
    case "CallFailed": {
      return "Your message was not sent, because iii had a problem of its own. Send it again.";
    }
    case "NoModelChosen": {
      return "Pick an agent and a model for this chat first.";
    }
    case "NoSuchProject": {
      return failure.project === ""
        ? "T3 Code has several projects. Choose the folder of one for this chat, or set the project for new chats in the settings of T3 Code."
        : `T3 Code has no project named “${failure.project}”. Change the project for new chats in the settings of T3 Code.`;
    }
    case "T3Away": {
      return `Your message was not sent. ${DETAILS[failure.reason]}`;
    }
    case "T3Refused": {
      return "T3 Code did not take the message. Look at the thread there; if it was deleted, begin a new chat.";
    }
    case "T3Unanswered": {
      return "The connection to T3 Code broke while it took your message. It may have it: look at the thread before you send it again.";
    }
    default: {
      return failure satisfies never;
    }
  }
};

/** Hands a message a person wrote in the console to its thread, or to a new one. */
const bringToThread = (chat: Chat, turn: Turn, entryId: string) =>
  Effect.gen(function* bringing() {
    const t3 = yield* T3;
    const chats = yield* Chats;
    const link = yield* t3.link;
    const list = yield* t3.list;
    if (chat.stop !== undefined) {
      yield* chats.follow(chat, link);
      yield* stopFirst(chat);
    }
    takeUp(chat, { entryId, id: turn.turn_id });
    hasEntry(chat, entryId);
    const isListed = list.threads.has(chat.threadId);
    const fate = yield* fateOf(chat.sessionId);
    if (fate === undefined) {
      // The harness says that this chat is T3 Code's. Written down before T3 hears of it: without
      // this nothing T3 says is ever written into the chat (`ours.ts`).
      yield* keepFate(chat.sessionId, "begun");
    }
    if (isListed || (fate !== undefined && fate !== "begun")) {
      const changed = yield* changedModel(chat, list, turn);
      if (!isListed) {
        // The chat is known and its thread is not in T3's list: a person archived it there.
        yield* link
          .dispatch({
            commandId: idFor("unarchive", entryId),
            threadId: chat.threadId,
            type: "thread.unarchive",
          })
          .pipe(
            Effect.catchTag("T3Refused", ({ message }) =>
              Effect.logWarning(`a thread did not come back: ${message}`)
            )
          );
      }
      if (changed !== undefined) {
        chat.changedTo = modelKey(changed);
      }
      yield* maybeTaken(
        passOn(chat, link, turn.message, entryId, changed),
        entryId
      );
    } else {
      yield* startThread(chat, link, turn, entryId);
    }
    yield* chats.follow(chat, link);
  });

export const turnLive = implement(takeTurn, (turn) =>
  Effect.gen(function* turnHandler() {
    yield* fromHarness;
    const log = yield* EvlogLogger;
    const chats = yield* Chats;
    const chat = chats.chatOf(turn.session_id);
    const entryId = turn.user_entry_id ?? "";
    log.set({ chat: { own: isOwnEntry(entryId), thread: chat.threadId } });
    if (isOwnEntry(entryId)) {
      // The turn this worker asked for, for a run T3 has already.
      const runId = chat.asked.get(entryId);
      chat.asked.delete(entryId);
      takeUp(
        chat,
        runId === undefined ? { id: turn.turn_id } : { id: turn.turn_id, runId }
      );
      // Handed over late, its run may be over already.
      yield* chats.lookAgain(chat);
      return { accepted: true };
    }
    // After a stop nothing goes on by itself. The console takes what waited back into its input
    // box; what another caller left in the queue ends here. A message from after the stop is new.
    if ((turn.message?.timestamp ?? 0) < (chat.stoppedAt ?? 0)) {
      yield* chats.giveUp(chat, turn.turn_id, NOT_SENT);
      return { accepted: true };
    }
    const giveUp = (failure: NotTaken) => {
      takeUp(chat, undefined);
      if (failure._tag !== "T3Unanswered" && chat.stop?.entryId === entryId) {
        // T3 never gets the message, so a Stop need not wait for it.
        chat.stop.entryId = undefined;
      }
      log.set({ chat: { failure: failure._tag } });
      return chats.giveUp(chat, turn.turn_id, whyNot(failure));
    };
    yield* bringToThread(chat, turn, entryId).pipe(
      Effect.catchTags({
        CallFailed: giveUp,
        NoModelChosen: giveUp,
        NoSuchProject: giveUp,
        T3Away: giveUp,
        T3Refused: giveUp,
        T3Unanswered: giveUp,
      })
    );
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
    hasEntry(chat, given.user_entry_id);
    yield* passOn(chat, link, given.message, given.user_entry_id);
    return { accepted: true };
  })
);

export const cancelLive = implement(cancelTurn, ({ session_id, turn_id }) =>
  Effect.gen(function* cancelHandler() {
    yield* fromHarness;
    const t3 = yield* T3;
    const chats = yield* Chats;
    const chat = chats.chatOf(session_id);
    yield* stopNow(chat, turn_id);
    const now = yield* t3.state;
    if (now._tag === "Connected") {
      if (chat.view !== undefined) {
        yield* applyStop(chat, chat.view, now.link);
      }
    } else {
      yield* say(
        chat,
        entryOf(turn_id, "stop-waits"),
        `${DETAILS[now.away.reason]} The agent may still work. It is stopped as soon as T3 Code is back.`
      );
    }
    return { cancelling: true };
  }).pipe(
    // Whatever failed just now, what is left of the Stop is carried out.
    Effect.ensuring(
      Effect.gen(function* later() {
        const chats = yield* Chats;
        const chat = chats.chatOf(session_id);
        yield* chats.lookAgain(chat);
        yield* rememberStop(chat).pipe(saidOnce("writing down a stop"));
      })
    )
  )
);

export const answerLive = implement(answerCard, (given) =>
  Effect.gen(function* answerHandler() {
    yield* fromHarness;
    const t3 = yield* T3;
    const chats = yield* Chats;
    const chat = chats.chatOf(given.session_id);
    const item = questionOf(chat, given.turn_id, given.question_id);
    if (item?.type !== "user_input_request") {
      return { delivered: false };
    }
    const command = {
      commandId: idFor("answer", given.question_id),
      requestId: item.requestId,
      threadId: chat.threadId,
    };
    const answer: Command = given.dismissed
      ? { ...command, type: "thread.user-input.dismiss" }
      : {
          ...command,
          ...answerFor(item, given.answers),
          type: "runtime-request.respond",
        };
    yield* t3.link.pipe(
      Effect.flatMap((link) => link.dispatch(answer)),
      Effect.tapError(() =>
        say(
          chat,
          entryOf(given.question_id, "not-delivered"),
          "Your answer may not have reached T3 Code. Look at the question there."
        ).pipe(saidOnce("saying that an answer was not delivered"))
      )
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

export const turnEndedLive = implement(turnEnded, ({ input }) =>
  Effect.gen(function* endedHandler() {
    const chats = yield* Chats;
    // iii says it of every chat, most of which are none of T3's.
    const chat = chats.known(input.session_id);
    if (chat !== undefined && chat.turn?.id === input.turn_id) {
      // Ended by the harness: while the run goes on it gets another turn.
      takeUp(chat, undefined);
      yield* chats.lookAgain(chat);
    }
    return {};
  })
);
