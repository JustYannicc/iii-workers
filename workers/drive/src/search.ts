// Search across every connected Google account: one page from each, merged newest first.
import { Effect } from "effect";
import { everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { searchFiles } from "./contracts.ts";
import type { FileType } from "./contracts.ts";
import { listPage, quoted, shaped } from "./drive.ts";
import { service } from "./service.ts";

// https://developers.google.com/workspace/drive/api/guides/search-files
const TYPES: Readonly<Record<typeof FileType.Type, string>> = {
  document: "mimeType = 'application/vnd.google-apps.document'",
  folder: "mimeType = 'application/vnd.google-apps.folder'",
  image: "mimeType contains 'image/'",
  pdf: "mimeType = 'application/pdf'",
  presentation: "mimeType = 'application/vnd.google-apps.presentation'",
  spreadsheet: "mimeType = 'application/vnd.google-apps.spreadsheet'",
};

/**
 * Drive's search for the input. Plain words match a file's name or its content (fullText also
 * reads names, but whole words only, so a name such as Budget_2026 needs name contains); a
 * query of Drive's own is kept in parentheses so its or cannot reach past it.
 */
export const searchOf = (input: {
  readonly text?: string;
  readonly query?: string;
  readonly type?: typeof FileType.Type;
}) =>
  [
    ...(input.text === undefined
      ? []
      : [
          `(name contains ${quoted(input.text)} or fullText contains ${quoted(input.text)})`,
        ]),
    ...(input.query === undefined ? [] : [`(${input.query})`]),
    ...(input.type === undefined ? [] : [TYPES[input.type]]),
    "trashed = false",
  ].join(" and ");

export const searchFilesLive = implement(searchFiles, (input) =>
  Effect.gen(function* search() {
    const log = yield* EvlogLogger;
    const limit = input.limit ?? 20;
    const q = searchOf(input);
    // What was searched for stays off the event: the words can be as private as the files.
    log.set({
      search: {
        query: input.query !== undefined,
        text: input.text !== undefined,
        type: input.type ?? null,
      },
    });
    // Each account's best `limit`: by date, or by relevance when there are words (Drive will not
    // sort those), then the newest of them all.
    const { missed, results } = yield* everyAccount(
      service.id,
      input.account,
      (account) => listPage(account, { q, size: limit })
    );
    const files = results
      .flatMap(({ account, value }) =>
        value.files.map((file) => ({ ...shaped(file), account }))
      )
      .toSorted((a, b) => b.modified_at.localeCompare(a.modified_at))
      .slice(0, limit);
    const incomplete = results.some(
      ({ value }) => value.incompleteSearch === true
    );
    log.set({ search: { files: files.length, incomplete } });
    return { files, incomplete, missed };
  })
);
