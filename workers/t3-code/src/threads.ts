// What any caller in iii may ask of T3 Code: its projects and threads, and a new thread.
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription } from "person-approval";

import {
  describeStart,
  projects,
  start,
  status,
  T3Unanswered,
  threads,
} from "./contracts.ts";
import { NoModelChosen, NoSuchProject } from "./failures.ts";
import { idFor } from "./ids.ts";
import { onOneLine } from "./limits.ts";
import { settings } from "./settings.ts";
import { asker, counted, signature } from "./started.ts";
import { BROKE } from "./t3/link.ts";
import { isListed, openProjects } from "./t3/list.ts";
import type { T3List } from "./t3/list.ts";
import { T3 } from "./t3/t3.ts";
import type { Project } from "./t3/wire.ts";

const THREADS_LISTED = 50;

type ShownProject = (typeof projects.output.Type)["projects"][number];

/** The one project `given` names, by id, folder or name. */
export const findProject = (list: T3List, given: string) => {
  const open = openProjects(list);
  const exact = open.find(
    ({ id, workspaceRoot }) => id === given || workspaceRoot === given
  );
  const named = open.filter(({ title }) => title === given);
  const only = exact ?? (named.length === 1 ? named[0] : undefined);
  return only === undefined
    ? Effect.fail(new NoSuchProject({ found: named.length, project: given }))
    : Effect.succeed(only);
};

/** The agent and model: the caller's, else the project's own, else the settings'. */
export const chooseModel = (
  project: Project,
  given: { readonly model?: string; readonly provider?: string }
) =>
  Effect.gen(function* choosing() {
    if (given.model !== undefined && given.provider !== undefined) {
      return { instanceId: given.provider, model: given.model };
    }
    if (given.model !== undefined || given.provider !== undefined) {
      return yield* new NoModelChosen({ project: project.id });
    }
    if (project.defaultModelSelection !== null) {
      return project.defaultModelSelection;
    }
    const { model, provider } = yield* settings.get;
    return model === "" || provider === ""
      ? yield* new NoModelChosen({ project: project.id })
      : { instanceId: provider, model };
  });

export const statusLive = implement(status, () =>
  Effect.gen(function* statusHandler() {
    const t3 = yield* T3;
    const state = yield* t3.state;
    return state._tag === "Connected"
      ? {
          connected: true,
          projects: openProjects(state.list).length,
          since: state.since,
          threads: [...state.list.threads.values()].filter(isListed).length,
        }
      : {
          connected: false,
          projects: 0,
          reason: state.away.reason,
          since: state.since,
          threads: 0,
        };
  })
);

const shownProject = (project: Project): ShownProject => {
  const shown = {
    folder: project.workspaceRoot,
    name: project.title,
    project_id: project.id,
  };
  const chosen = project.defaultModelSelection;
  return chosen === null
    ? shown
    : { ...shown, model: chosen.model, provider: chosen.instanceId };
};

export const projectsLive = implement(projects, () =>
  Effect.gen(function* projectsHandler() {
    const t3 = yield* T3;
    const open = openProjects(yield* t3.list);
    return { projects: open.map(shownProject) };
  })
);

export const threadsLive = implement(threads, ({ limit, project }) =>
  Effect.gen(function* threadsHandler() {
    const t3 = yield* T3;
    const list = yield* t3.list;
    const only =
      project === undefined ? undefined : yield* findProject(list, project);
    const listed = [...list.threads.values()]
      .filter(isListed)
      .filter(({ projectId }) => only === undefined || projectId === only.id)
      .toSorted((one, other) => other.updatedAt.localeCompare(one.updatedAt));
    return {
      threads: listed.slice(0, limit ?? THREADS_LISTED).map((thread) => ({
        project_id: thread.projectId,
        status: thread.status,
        thread_id: thread.id,
        title: thread.title,
        updated_at: thread.updatedAt,
        waits_for_answer: thread.pendingRuntimeRequest !== null,
      })),
      total: listed.length,
    };
  })
);

const TITLE_LENGTH = 80;

/** A title until T3 writes its own: the message's first line, short. */
export const titleFrom = (message: string) => {
  const first = message.trim().split("\n", 1)[0]?.trim() ?? "";
  return first.length > TITLE_LENGTH
    ? `${first.slice(0, TITLE_LENGTH - 1).trimEnd()}…`
    : first || "Thread from iii";
};

export const startLive = implement(start, (input) =>
  Effect.gen(function* startHandler() {
    const log = yield* EvlogLogger;
    const t3 = yield* T3;
    const list = yield* t3.list;
    const project = yield* findProject(list, input.project);
    const model = yield* chooseModel(project, input);
    log.set({
      t3: {
        model: model.model,
        project: project.id,
        provider: model.instanceId,
      },
    });
    const request =
      input.request_id ?? (yield* Effect.sync(() => randomUUID()));
    // The project and the message are part of it: two callers may count their requests alike.
    const same = [request, project.id, input.message];
    const link = yield* t3.link;
    const threadId = idFor("start-thread", ...same);
    const by = yield* asker;
    const from = yield* signature(by);
    const launch = link
      .launch({
        commandId: idFor("start", ...same),
        generateTitle: input.title === undefined,
        initialMessage: {
          attachments: [],
          messageId: idFor("start-message", ...same),
          text: `${input.message}${from}`,
        },
        interactionMode: "default",
        modelSelection: model,
        projectId: project.id,
        // As T3 starts its own: the agent may do what the person may.
        runtimeMode: "full-access",
        threadId,
        title: input.title ?? titleFrom(input.message),
        workspaceStrategy:
          input.worktree === undefined
            ? { type: "root" }
            : { baseRef: input.worktree, type: "worktree" },
      })
      .pipe(
        // T3 goes on with what it has taken, so a new request would start a second agent.
        Effect.mapError((failure) =>
          failure._tag === "T3Away" || failure.refusal === BROKE
            ? new T3Unanswered({ request_id: request })
            : failure
        ),
        Effect.map((taken) => ({
          already_started: taken.resumed,
          // T3 calls it what it was told to; what it answers could be anything.
          thread_id: threadId,
        }))
      );
    const started = yield* by.isCounted
      ? counted(list, threadId, launch)
      : launch;
    log.set({ t3: { agent: by.isAgent, thread: started.thread_id } });
    return started;
  })
);

/** iii's approval gate makes one line of the question and cuts it here, counted by character. */
const LONGEST_LINE = 256;
const LONGEST_PROJECT = 36;
const LONGEST_NAME = 20;

/** As the gate counts them: a pair is one, and half of one is replaced. */
const characters = (words: string) => words.toWellFormed().match(/./gsu) ?? [];

/**
 * The beginning of the task in what is left of the line, and how much of it is not shown: what
 * nobody could see counts too, since the agent reads it.
 */
const beginning = (message: string, room: number) => {
  const seen = characters(onOneLine(message));
  const all = characters(message.replaceAll(/\s+/gu, " ").trim()).length;
  if (seen.length === all && all <= room) {
    return seen.join("");
  }
  const rest = (shown: number) => `… (${all - shown} more characters)`;
  const shown = Math.min(seen.length, room - rest(0).length);
  return `${seen.slice(0, shown).join("")}${rest(shown)}`;
};

/** What the caller chose, on one line, without quotes of its own and without what nobody sees. */
const plain = (given: string) =>
  onOneLine(given.toWellFormed().replaceAll(/["“”„«»]/gu, " "));

/**
 * It cannot pass for the rest of the question, nor push it out. A long one loses its middle, since a
 * folder is told apart by its end.
 */
const named = (given: string, longest = LONGEST_NAME) => {
  const words = characters(plain(given));
  const half = Math.floor((longest - 1) / 2);
  return words.length > longest
    ? `“${words.slice(0, half).join("")}…${words.slice(-half).join("")}”`
    : `“${words.join("")}”`;
};

/** The question a person answers when their approval gate holds an agent's call. */
export const describeStartLive = implementDescription(
  describeStart,
  ({ message, model, project, provider, worktree }) => {
    const agent =
      model === undefined || provider === undefined
        ? "the project's own agent"
        : `agent ${named(provider)}, model ${named(model)}`;
    const where =
      worktree === undefined ? "" : `, new worktree from ${named(worktree)}`;
    // Another project may be called just what is shown here.
    const isAltered = [project, provider, model, worktree].some(
      (given) => given !== undefined && plain(given) !== given
    );
    const about = `Start a T3 Code thread in ${named(project, LONGEST_PROJECT)}, full access, ${agent}${where}${isAltered ? ", a name not shown exactly" : ""}: `;
    return `${about}${beginning(message, LONGEST_LINE - characters(about).length)}`;
  }
);
