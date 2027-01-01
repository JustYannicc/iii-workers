// Search across every connected Google account: one page from each, merged newest first.
import { Effect, Predicate } from "effect";
import { everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { searchFiles, ServiceRefused } from "./contracts.ts";
import type { FileType } from "./contracts.ts";
import { quoted, refuse, shaped } from "./drive.ts";
import { searchPage } from "./search-page.ts";
import { service } from "./service.ts";
import { filesPage } from "./tool-search.ts";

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
    const page = input.page_token;
    if (page !== undefined && input.account === undefined) {
      return yield* refuse(400, "pass the account that came with page_token");
    }
    const token = Predicate.isString(page)
      ? page
      : (page?.start_page_token ?? undefined);
    const found = yield* everyAccount(service.id, input.account, (account) =>
      filesPage(account, { q, size: limit, token }, input)
    );
    const files = found.results
      .flatMap(({ account, value }) =>
        value.files.map((file) => ({ ...shaped(file), account }))
      )
      .toSorted((a, b) => b.modified_at.localeCompare(a.modified_at));
    const answer = searchPage(found, files, q, limit, page);
    if (answer instanceof ServiceRefused) {
      return yield* answer;
    }
    log.set({
      search: { files: answer.files.length, incomplete: answer.incomplete },
    });
    return answer;
  })
);
