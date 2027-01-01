import { given } from "connect/service";
import { byRoute, onItsWay } from "connect/tools";
import { Effect, Schema } from "effect";

import { Email, Id, NotText } from "./contracts.ts";
import type { FileDetails } from "./contracts.ts";
import { refuse, SHORTCUT, SPREADSHEET } from "./drive.ts";
import { warningFor } from "./read-part.ts";
import { service } from "./service.ts";
import { permissionsOf } from "./tool-lists.ts";
import { Summary, summary } from "./tool-search.ts";
import { driveTools, unreadable } from "./tools.ts";

const text = Schema.optionalKey(Schema.String);
const flag = Schema.optionalKey(Schema.Boolean);
const Metadata = Schema.Struct({
  ...Summary.fields,
  createdTime: text,
  description: text,
  downloadRestriction: Schema.optionalKey(
    Schema.Struct({ restrictedReader: flag, restrictedWriter: flag })
  ),
  fileSize: text,
  lastModifyingUserEmail: Schema.optionalKey(Email),
  owner: Schema.optionalKey(Email),
  parentId: text,
  publishMetadata: Schema.optionalKey(
    Schema.Struct({ publishedRevisionId: text, publishedUrl: text })
  ),
  readOnly: flag,
  sharedDriveId: text,
  shortcutDetails: Schema.optionalKey(
    Schema.Struct({ targetFileId: Schema.optionalKey(Id) })
  ),
  starred: flag,
  trashed: flag,
  viewedByMeTime: text,
  visibility: text,
  writersCanShare: flag,
});

const metadata = (account: string | undefined, id: string, rich = false) =>
  driveTools
    .callTool(
      "get_file_metadata",
      {
        account,
        arguments: {
          fileId: id,
          excludeContentSnippets: true,
          ...(rich && { includeRichMetadata: true }),
        },
      },
      Metadata
    )
    .pipe(
      Effect.filterOrFail(
        (file) => file.id === id || (id === "root" && file.id !== undefined),
        () => unreadable("Google did not identify the requested file")
      )
    );

const Content = Schema.Struct({
  fileContent: text,
  textFormattingNotSupported: flag,
});
export const readByTools = (account: string | undefined, id: string) =>
  Effect.gen(function* read() {
    const found = yield* metadata(account, id);
    const target = found.shortcutDetails?.targetFileId;
    if (found.mimeType === SHORTCUT && target === undefined) {
      return yield* unreadable("Google did not identify the shortcut's target");
    }
    const file =
      found.mimeType === SHORTCUT && target !== undefined
        ? yield* metadata(account, target)
        : found;
    const { id: fileId, mimeType, title } = file;
    if (fileId === undefined || mimeType === undefined || title === undefined) {
      return yield* unreadable("Google left out the file's id, type or title");
    }
    const notText = () =>
      new NotText({ mime_type: mimeType, web_link: file.viewUrl ?? null });
    if (
      !mimeType.startsWith("text/") &&
      ![
        "application/vnd.google-apps.document",
        "application/vnd.google-apps.presentation",
        SPREADSHEET,
      ].includes(mimeType)
    ) {
      return yield* notText();
    }
    const content = yield* driveTools.callTool(
      "read_file_content",
      { account, arguments: { fileId, includeComments: false } },
      Content
    );
    if (content.textFormattingNotSupported === true) {
      return yield* notText();
    }
    if (content.fileContent === undefined) {
      return yield* unreadable("Google did not return the file's text");
    }
    return {
      format: "text" as const,
      id: fileId,
      left_out: warningFor(mimeType),
      mime_type: mimeType,
      name: title,
      text: content.fileContent,
    };
  });

// Connect uses Google's email as identity.name. Reuse the same answer that chose the
// route. A display name or the local name of a connection says nothing about ownership.
export const withIdentity = <A, E, R, B, F, S>(
  account: string | undefined,
  tools: (email: string) => Effect.Effect<A, E, R>,
  api: () => Effect.Effect<B, F, S>
) =>
  Effect.gen(function* choose() {
    const find = yield* Effect.cached(service.find(account));
    return yield* byRoute({
      api,
      tools: () =>
        Effect.gen(function* asPerson() {
          const row = yield* find;
          if (
            row.identity_unknown === true ||
            !Schema.is(Email)(row.identity.name)
          ) {
            return yield* unreadable(
              "Google did not identify the signed-in account"
            );
          }
          return yield* tools(row.identity.name);
        }),
    }).pipe(onItsWay({ id: service.id, find: () => find }, account));
  });

const ownerOf = (file: typeof Metadata.Type, email: string) => {
  if (file.owner === undefined || file.sharedDriveId !== undefined) {
    return Effect.fail(
      refuse(
        400,
        "Google's tool cannot confirm individual ownership for this file"
      )
    );
  }
  return Effect.succeed(file.owner === email);
};

const sharedWithOthers = (
  account: string | undefined,
  id: string,
  owned: boolean,
  email: string,
  visibility: string | undefined
) =>
  Effect.gen(function* sharing() {
    const permissions = yield* permissionsOf({
      ...given({ account }),
      file_id: id,
    });
    const shared =
      (visibility !== undefined &&
        [
          "PUBLIC",
          "UNLISTED",
          "PUBLIC_TO_DOMAIN",
          "UNLISTED_TO_DOMAIN",
        ].includes(visibility)) ||
      permissions.some((each) => each.role !== "owner" && each.view === null);
    if (
      !shared &&
      !(
        owned &&
        permissions.some(
          (each) => each.role === "owner" && each.email === email
        )
      )
    ) {
      return yield* unreadable(
        "Google did not show whether this file is shared"
      );
    }
    return shared;
  });

export const detailsByTools = (
  account: string | undefined,
  id: string,
  email: string
) =>
  Effect.gen(function* get() {
    const file = yield* metadata(account, id, true);
    const basic = yield* summary(file);
    const owned = yield* ownerOf(file, email);
    const {
      readOnly,
      starred,
      trashed,
      downloadRestriction: restriction,
    } = file;
    const restricted =
      restriction?.restrictedWriter === true || restriction?.restrictedReader;
    if (
      readOnly === undefined ||
      starred === undefined ||
      trashed === undefined ||
      restricted === undefined
    ) {
      return yield* unreadable(
        "Google left out the file's lock, star, trash or download restrictions"
      );
    }
    const shared = yield* sharedWithOthers(
      account,
      basic.id,
      owned,
      email,
      file.visibility
    );
    return {
      id: basic.id,
      mime_type: basic.mimeType,
      modified_at: basic.modifiedTime,
      name: basic.name,
      web_link: basic.webViewLink ?? null,
      created_at: file.createdTime ?? null,
      description: file.description ?? null,
      drive_id: file.sharedDriveId ?? null,
      editors_can_share: file.writersCanShare ?? null,
      folder_color: null,
      locked: readOnly,
      owned_by_me: owned,
      parents: file.parentId === undefined ? [] : [file.parentId],
      shared,
      shortcut_to: file.shortcutDetails?.targetFileId ?? null,
      size: file.fileSize ?? null,
      starred,
      trashed,
      viewed_at: file.viewedByMeTime ?? null,
      viewers_can_copy: !restricted,
    } satisfies FileDetails;
  });

export const readersByTools = (
  account: string | undefined,
  id: string,
  email: string
) =>
  Effect.gen(function* readers() {
    const file = yield* metadata(account, id, true);
    const owned = yield* ownerOf(file, email);
    if (file.id === undefined || file.title === undefined) {
      return yield* unreadable("Google did not give the file's title and id");
    }
    // A different last editor cannot rule out an earlier edit by this account. Nor
    // does missing publishMetadata prove the file has never been published.
    if (file.lastModifyingUserEmail !== email) {
      return yield* refuse(
        400,
        "Google's tool shows only the last editor and cannot tell whether this account ever edited the file"
      );
    }
    const permissions = yield* permissionsOf({
      ...given({ account }),
      file_id: file.id,
    });
    const open =
      file.visibility === "PUBLIC" ||
      file.visibility === "UNLISTED" ||
      file.publishMetadata !== undefined ||
      permissions.some(
        (each) => each.type === "anyone" && each.view !== "metadata"
      );
    return {
      anyone: open ? true : null,
      drive_member: false,
      edited_by_me: true,
      name: file.title,
      owned_by_me: owned,
    };
  });
