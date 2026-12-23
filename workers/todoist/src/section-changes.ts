// Sections added, changed, put away and deleted. A deletion waits for the person's approval, then
// checks the section is the one they read about.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, isSection, quoted } from "./approved.ts";
import {
  archiveSection,
  createSection,
  deleteSection,
  describeDeleteSection,
  getSection,
  listArchivedSections,
  Section,
  unarchiveSection,
  updateSection,
} from "./contracts.ts";
import { todoist } from "./service.ts";

/** One page of a project's archived sections; the last leaves `next_cursor` out. */
const ArchivedPage = Schema.Struct({
  next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sections: Schema.optionalKey(Schema.Array(Section)),
});

export const getSectionLive = implement(getSection, ({ account, id }) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { section: id },
      path: "/api/v1/sections/{section}",
    })
    .pipe(todoist.as(Section))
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
    todoist
      .send({
        account,
        body: given(fields),
        method: "POST",
        params: { section: id },
        path: "/api/v1/sections/{section}",
      })
      .pipe(todoist.as(Section))
);

export const archiveSectionLive = implement(archiveSection, ({ account, id }) =>
  todoist
    .send({
      account,
      method: "POST",
      params: { section: id },
      path: "/api/v1/sections/{section}/archive",
    })
    .pipe(todoist.as(Section))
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

export const describeDeleteSectionLive = implementDescription(
  describeDeleteSection,
  ({ account, id, name_now }: typeof deleteSection.input.Type) =>
    `Delete the Todoist section ${quoted(name_now)} (${id}) of ${asAccount(account)} for good, with all its tasks, for everyone in the project`
);

export const sectionChangesLive = [
  getSectionLive,
  listArchivedSectionsLive,
  createSectionLive,
  updateSectionLive,
  archiveSectionLive,
  unarchiveSectionLive,
  deleteSectionLive,
  describeDeleteSectionLive,
] as const;
