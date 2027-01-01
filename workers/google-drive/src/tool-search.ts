// Google's search results and metadata describe a file in the same words.
import { byRoute, onItsWay } from "connect/tools";
import { Effect, Schema } from "effect";

import { Id } from "./contracts.ts";
import type { searchFiles } from "./contracts.ts";
import { listPage, ORDERS, refuse, sortable } from "./drive.ts";
import type { DriveFile, FileList, Page } from "./drive.ts";
import { service } from "./service.ts";
import { toolQuery } from "./tool-query.ts";
import { driveTools, unreadable } from "./tools.ts";

const text = Schema.optionalKey(Schema.String);

export const Summary = Schema.Struct({
  id: Schema.optionalKey(Id),
  // NotText includes the type in its message, so never take arbitrary words here.
  mimeType: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^[a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+$/u)
    )
  ),
  modifiedTime: text,
  title: text,
  viewUrl: text,
});

export const summary = (
  file: typeof Summary.Type
): Effect.Effect<DriveFile, ReturnType<typeof unreadable>> => {
  const { id, mimeType, modifiedTime, title, viewUrl } = file;
  if (
    id === undefined ||
    mimeType === undefined ||
    modifiedTime === undefined ||
    !Number.isFinite(Date.parse(modifiedTime)) ||
    title === undefined
  ) {
    return Effect.fail(
      unreadable("a file lacks its id, type, modification time or title")
    );
  }
  return Effect.succeed({
    id,
    mimeType,
    modifiedTime,
    name: title,
    ...(viewUrl !== undefined && { webViewLink: viewUrl }),
  });
};

// Google documents {} as the end of a search. Only an empty object may
// stand for that, never an unrelated answer with an unrecognised field.
const Results = Schema.StructWithRest(
  Schema.Struct({
    files: Schema.optionalKey(Schema.Array(Summary)),
    nextPageToken: text,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
).check(
  Schema.makeFilter((result) =>
    Object.keys(result).every(
      (key) => key === "files" || key === "nextPageToken"
    )
  )
);

const searchByTools = (
  account: string | undefined,
  page: Page,
  search?: typeof searchFiles.input.Type
) =>
  Effect.gen(function* searchPage() {
    const query = toolQuery(page.q);
    // Check the raw group on its own too. A stray closing parenthesis must not
    // let an or reach past the search's type and trash filters.
    if (
      query === undefined ||
      (search?.query !== undefined && toolQuery(search.query) === undefined)
    ) {
      return yield* refuse(
        400,
        "Google's tool cannot search those words or filters as written. Use a simple name, fullText, type, date, folder, sharing, star or trash filter and put file types in mimeType"
      );
    }
    const order = page.order ?? ORDERS.modified;
    if (order !== ORDERS.modified && order !== ORDERS.opened) {
      return yield* refuse(
        400,
        "Google's tool sorts only by modified or opened"
      );
    }
    const result = yield* driveTools.callTool(
      "search_files",
      {
        account,
        arguments: {
          excludeContentSnippets: true,
          ...(sortable(page.q) && { orderBy: order }),
          ...(page.token !== undefined && { pageToken: page.token }),
          pageSize: page.size,
          query,
        },
      },
      Results
    );
    const files = yield* Effect.all((result.files ?? []).map(summary));
    if (files.length > page.size) {
      return yield* unreadable(
        "Google returned more files than the page holds"
      );
    }
    const found: typeof FileList.Type = {
      files,
      ...(result.nextPageToken !== undefined &&
        result.nextPageToken !== "" && { nextPageToken: result.nextPageToken }),
    };
    return found;
  });

export const filesPage = (
  account: string | undefined,
  page: Page,
  search?: typeof searchFiles.input.Type
) =>
  byRoute({
    api: () => listPage(account, page),
    tools: () => searchByTools(account, page, search),
  }).pipe(onItsWay(service, account));
