// A section or parent determines the project just as a project id does.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { heldTo, isSeenBy, sectionAt } from "./approved.ts";
import { describeMoveShared, moveSharedTask, moveTask } from "./contracts.ts";
import { onlyMine, placeAt, refuse, sameTask, taskAt } from "./places.ts";
import { todoist } from "./service.ts";
import { linkedTask, TaskAnswer } from "./shapes.ts";
import { fitted, quoted } from "./words.ts";

type Move = typeof moveTask.input.Type;
type Shared = typeof moveSharedTask.input.Type;

const destination = ({ account, parent_id, project_id, section_id }: Move) =>
  Effect.gen(function* resolve() {
    if (parent_id !== undefined) {
      const parent = yield* taskAt(account, parent_id);
      return {
        body: { parent_id },
        name: parent.content,
        project: parent.project_id,
      };
    }
    if (section_id !== undefined) {
      const section = yield* sectionAt(account, section_id);
      return {
        body: { section_id },
        name: section.name,
        project: section.project_id,
      };
    }
    if (project_id === undefined) {
      return yield* refuse(400, "Give a project, a section or a parent task.");
    }
    return { body: { project_id }, name: undefined, project: project_id };
  });

const move = ({ account, id }: Move, body: Readonly<Record<string, string>>) =>
  todoist
    .send({
      account,
      body,
      method: "POST",
      params: { task: id },
      path: "/api/v1/tasks/{task}/move",
    })
    .pipe(todoist.as(TaskAnswer), Effect.map(linkedTask));

const moveTaskLive = implement(moveTask, (input) =>
  Effect.gen(function* movePrivately() {
    const { id } = input;
    const { account } = yield* todoist.find(input.account);
    const task = yield* taskAt(account, id);
    const from = yield* placeAt(account, task.project_id);
    const to = yield* destination({ ...input, account });
    const target =
      to.project === from.id ? from : yield* placeAt(account, to.project);
    if (!onlyMine(from) || !onlyMine(target)) {
      return yield* refuse(
        403,
        "Either project may be shared. Nothing moved. Use todoist::tasks::move-shared with approval if available, or ask the person to move it in Todoist."
      );
    }
    return yield* move({ account, id }, to.body);
  })
);

const moveSharedTaskLive = implement(moveSharedTask, (input) =>
  Effect.gen(function* moveWithApproval() {
    yield* requirePersonApproval(moveSharedTask);
    const { id, parent_id, section_id } = input;
    const { account } = yield* todoist.find(input.account);
    yield* sameTask(account, id, input);
    const to = yield* destination({ ...input, account });
    yield* heldTo(
      parent_id === undefined ? "section" : "task",
      parent_id ?? section_id ?? id,
      to.name === input.to_name
    );
    const target = yield* placeAt(account, to.project);
    yield* heldTo("project", to.project, target.name === input.to_project_name);
    yield* isSeenBy(target, input.visibility_now);
    return yield* move({ account, id }, to.body);
  })
);

const audience = {
  public: "anyone with the link",
  restricted: "project members",
  team: "the whole workspace",
  unknown: "possibly anyone",
} as const;

export const describeMoveSharedLive = implementDescription(
  describeMoveShared,
  (input: Shared) =>
    fitted(
      (most) => {
        const place = input.parent_id === undefined ? "in section" : "under";
        const detail =
          input.to_name === undefined
            ? ""
            : ` ${place} ${quoted(input.to_name, most)}`;
        return `Move Todoist task ${quoted(input.title, most)} and its sub-tasks from ${quoted(input.project_name, most)} to ${quoted(input.to_project_name, most)}${detail}. Visible to ${audience[input.visibility_now]}`;
      },
      input.account,
      input.id
    )
);

export const moves = [
  moveTaskLive,
  moveSharedTaskLive,
  describeMoveSharedLive,
] as const;
