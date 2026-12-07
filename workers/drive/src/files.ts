// The handlers: each is one or two requests through connect, decoded with what Drive answers and
// shaped into the function's output.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { getFile, listFiles, NotText, readFile } from "./contracts.ts";
import { service } from "./service.ts";

const FIELDS = "id,name,mimeType,modifiedTime,webViewLink";
const MOST_TEXT = 100_000;

// The parts of Drive's answers this worker reads; the rest is dropped.
const DriveFile = Schema.Struct({
  id: Schema.String,
  mimeType: Schema.String,
  modifiedTime: Schema.String,
  name: Schema.String,
  webViewLink: Schema.optionalKey(Schema.String),
});
const FileList = Schema.Struct({
  files: Schema.Array(DriveFile),
  nextPageToken: Schema.optionalKey(Schema.String),
});

const shaped = (file: typeof DriveFile.Type) => ({
  id: file.id,
  mime_type: file.mimeType,
  modified_at: file.modifiedTime,
  name: file.name,
  web_link: file.webViewLink ?? null,
});

const path = (id: string) => `/drive/v3/files/${encodeURIComponent(id)}`;

// Google's own formats are exported; a file that is already text is downloaded as it is.
const EXPORTS: Readonly<Record<string, string>> = {
  "application/vnd.google-apps.document": "text/plain",
  "application/vnd.google-apps.presentation": "text/plain",
  "application/vnd.google-apps.spreadsheet": "text/csv",
};
const isText = (mime: string) =>
  mime.startsWith("text/") || mime === "application/json";

export const listFilesLive = implement(listFiles, (input) =>
  service
    .send({
      account: input.account,
      method: "GET",
      path: "/drive/v3/files",
      query: {
        fields: `nextPageToken,files(${FIELDS})`,
        orderBy: "modifiedTime desc",
        pageSize: input.limit ?? 20,
        pageToken: input.page_token,
        q: input.query,
      },
    })
    .pipe(
      service.as(FileList),
      Effect.map((list) => ({
        files: list.files.map(shaped),
        next_page_token: list.nextPageToken ?? null,
      }))
    )
);

const metadata = (account: string | undefined, id: string) =>
  service
    .send({ account, method: "GET", path: path(id), query: { fields: FIELDS } })
    .pipe(service.as(DriveFile));

export const getFileLive = implement(getFile, ({ account, id }) =>
  metadata(account, id).pipe(Effect.map(shaped))
);

export const readFileLive = implement(readFile, ({ account, id }) =>
  Effect.gen(function* read() {
    const file = yield* metadata(account, id);
    const exportAs = EXPORTS[file.mimeType];
    if (exportAs === undefined && !isText(file.mimeType)) {
      return yield* new NotText({ mime_type: file.mimeType });
    }
    const body = yield* service.send({
      account,
      method: "GET",
      path: exportAs === undefined ? path(id) : `${path(id)}/export`,
      query: exportAs === undefined ? { alt: "media" } : { mimeType: exportAs },
    });
    // Connect parses a JSON file; it is text all the same.
    const text = typeof body === "string" ? body : JSON.stringify(body ?? "");
    return {
      mime_type: file.mimeType,
      name: file.name,
      text: text.slice(0, MOST_TEXT),
      truncated: text.length > MOST_TEXT,
    };
  })
);
