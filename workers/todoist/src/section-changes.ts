// Sections added, changed, put away and deleted. A deletion waits for the person's approval, then
// checks the section is the one they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  below,
  heldTo,
  isSection,
  openIn,
  sectionAt,
  wordsBefore,
} from "./approved.ts";
import { AsksFirst } from "./asks-first.ts";
import {
  archiveSection,
  archiveWholeSection,
  createSection,
  deleteSection,
  describeArchiveWholeSection,
  describeDeleteSection,
  getSection,
  listArchivedSections,
  Section,
  unarchiveSection,
  updateSection,
} from "./contracts.ts";
import { todoist } from "./service.ts";
import { fitted, quoted } from "./words.ts";

/** One page of a project's archived sections; the last leaves `next_cursor` out. */
const ArchivedPage = Schema.Struct({
  next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sections: Schema.optionalKey(Schema.Array(Section)),
});

export const getSectionLive = implement(getSection, ({ account, id }) =>
  sectionAt(account, id)
);

export const listArchivedSectionsLive = implement(
  listArchivedSections,
  ({ account, cursor, limit, project_id }) =>
    todoist
      .send({
        account,
        method: "GET",
        path: "/api/v1/sections/archived",
        query: { cursor, limit, project_id },
      })
      .pipe(
        todoist.as(ArchivedPage),
        Effect.map(({ next_cursor, sections }) => ({
          next_cursor: next_cursor ?? null,
          sections: sections ?? [],
        }))
      )
);

export const createSectionLive = implement(
  createSection,
  ({ account, ...fields }) =>
    Effect.gen(function* creating() {
      const log = yield* EvlogLogger;
      const made = yield* todoist
        .send({
          account,
          body: given(fields),
          method: "POST",
          path: "/api/v1/sections",
        })
        .pipe(todoist.as(Section));
      log.set({ todoist: { section: made.id } });
      return made;
    })
);

export const updateSectionLive = implement(
  updateSection,
  ({ account, id, ...fields }) =>
    Effect.gen(function* updating() {
      const before = yield* wordsBefore(
        fields,
        ["name", "description"],
        sectionAt(account, id)
      );
      const { description } = fields;
      const changed = yield* todoist
        .send({
          account,
          // "Pass null to clear the value", as Todoist's reference says of a section's notes.
          body: given({
            ...fields,
            description: description === "" ? null : description,
          }),
          method: "POST",
          params: { section: id },
          path: "/api/v1/sections/{section}",
        })
        .pipe(todoist.as(Section));
      return { ...changed, ...before };
    })
);

/** The open tasks in a section, with those below them. */
const openInSection = (
  account: string | undefined,
  { id, project_id }: typeof Section.Type
) =>
  openIn(account, project_id).pipe(
    Effect.map((tasks) => {
      const inIt = tasks.filter(({ section_id }) => section_id === id);
      const all = new Set(
        inIt.flatMap((task) => [task, ...below(task.id, tasks)])
      );
      return [...all].map((task) => ({ content: task.content, id: task.id }));
    })
  );

const sendArchive = (account: string | undefined, id: string) =>
  todoist
    .send({
      account,
      method: "POST",
      params: { section: id },
      path: "/api/v1/sections/{section}/archive",
    })
    .pipe(todoist.as(Section));

// Todoist's help says of an unarchived section that "tasks saved to it will remain completed":
// https://www.todoist.com/help/articles/introduction-to-sections-rOrK0aEn
export const archiveSectionLive = implement(archiveSection, ({ account, id }) =>
  Effect.gen(function* archiving() {
    const section = yield* sectionAt(account, id);
    const open = yield* openInSection(account, section);
    if (open.length > 0) {
      return yield* new AsksFirst({
        function_id: archiveWholeSection.id,
        id,
        reason: "tasks_open",
      });
    }
    return yield* sendArchive(account, id);
  })
);

export const archiveWholeSectionLive = implement(
  archiveWholeSection,
  ({ account, id, name_now, open_tasks }) =>
    Effect.gen(function* archiving() {
      yield* requirePersonApproval(archiveWholeSection);
      const section = yield* isSection({ account, id, name: name_now });
      const open = yield* openInSection(account, section);
      yield* heldTo(
        "section",
        id,
        open.length === open_tasks,
        "open_tasks_differ"
      );
      const archived = yield* sendArchive(account, id);
      return { ...archived, completed_tasks: open };
    })
);

export const unarchiveSectionLive = implement(
  unarchiveSection,
  ({ account, id }) =>
    todoist
      .send({
        account,
        method: "POST",
        params: { section: id },
        path: "/api/v1/sections/{section}/unarchive",
      })
      .pipe(todoist.as(Section))
);

export const deleteSectionLive = implement(
  deleteSection,
  ({ account, id, name_now }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteSection);
      yield* isSection({ account, id, name: name_now });
      yield* todoist.send({
        account,
        method: "DELETE",
        params: { section: id },
        path: "/api/v1/sections/{section}",
      });
      return { id };
    })
);

/**
 * What becomes of the open tasks in a section that is archived: completed, which Todoist tells whoever
 * assigned one, and maybe whoever has it ("Live notifications", https://developer.todoist.com/api/v1).
 */
const completes = (open_tasks: number) => {
  if (open_tasks === 0) {
    return "No open task is in it";
  }
  return open_tasks === 1
    ? "The open task in it is completed and stays so when it comes back; whoever made, assigned or has it may be told"
    : `The ${open_tasks} open tasks in it are completed and stay so when it comes back; whoever made, assigned or has them may be told`;
};

export const describeArchiveWholeSectionLive = implementDescription(
  describeArchiveWholeSection,
  ({
    account,
    id,
    name_now,
    open_tasks,
  }: typeof archiveWholeSection.input.Type) =>
    fitted(
      (most) =>
        `Archive the Todoist section ${quoted(name_now, most)} for everyone in the project. ${completes(open_tasks)}`,
      account,
      id
    )
);

export const describeDeleteSectionLive = implementDescription(
  describeDeleteSection,
  ({ account, id, name_now }: typeof deleteSection.input.Type) =>
    fitted(
      (most) =>
        `Delete the Todoist section ${quoted(name_now, most)} for good, with all its tasks, completed ones too, for everyone in the project`,
      account,
      id
    )
);

export const sectionChangesLive = [
  getSectionLive,
  listArchivedSectionsLive,
  createSectionLive,
  updateSectionLive,
  archiveSectionLive,
  archiveWholeSectionLive,
  unarchiveSectionLive,
  deleteSectionLive,
  describeArchiveWholeSectionLive,
  describeDeleteSectionLive,
] as const;
