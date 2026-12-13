// Finding a person's Takeout archives through google-drive; reading inside one waits on ranged
// reads. The contracts are in export-contracts.ts.
import { ServiceUnavailable } from "connect/contracts";
import { ServiceRefused } from "connect/service";
import { Effect } from "effect";
import { listFiles } from "google-drive/contracts";
import { call, CallFailed, EvlogLogger, implement } from "iii-effect";
import { refusing } from "person-approval";

import { listExports, readExport } from "./export-contracts.ts";
import { NotOffered } from "./planned-contracts.ts";

// What stops a call before google-drive runs it, because a rule or the engine does not allow it.
// Rules the engine could not read are not a refusal: that is Drive away, for now.
const NOT_ALLOWED = new Set(["denied", "held", "FORBIDDEN"]);

// Takeout names every part takeout-<time>-<n>.zip or .tgz. Drive's search cannot match the end of
// a name, and what type Drive gives each is not documented, so the ending is checked here; only
// the person's own files, not ones shared with them.
const TAKEOUT =
  "name contains 'takeout-' and trashed = false and 'me' in owners and mimeType != 'application/vnd.google-apps.folder'";
const ARCHIVE = /^takeout-.*\.(?:zip|tgz|tar\.gz)$/iu;

/**
 * A call to google-drive that ended in the engine, as one of this function's failures. A read, so
 * nothing changed: a rule saying no, or google-drive on another contract version, is a refusal;
 * anything else is Drive away.
 */
export const driveFailure = (failure: CallFailed) => {
  if (NOT_ALLOWED.has(failure.code)) {
    return new ServiceRefused({
      reason: `the call to google-drive was not allowed (${failure.code}): ${failure.message}`,
      service: "google-drive",
      status: 403,
    });
  }
  if (failure.code === "invalid_input") {
    return new ServiceRefused({
      reason: `google-drive serves another version of files::list: ${failure.message}`,
      service: "google-drive",
      status: 400,
    });
  }
  return new ServiceUnavailable({
    reason:
      failure.code === "function_not_found"
        ? "the google-drive worker is not running"
        : `the call to google-drive ended with ${failure.code}`,
    service: "google-drive",
  });
};

/** The search google-drive is asked for the person's Takeout archives. */
interface ArchiveSearch {
  account?: string;
  limit?: number;
  order: "created";
  page_token?: string;
  query: string;
}

export const listExportsLive = implement(listExports, (input) =>
  Effect.gen(function* listed() {
    const request: ArchiveSearch = { order: "created", query: TAKEOUT };
    if (input.account !== undefined) {
      request.account = input.account;
    }
    if (input.limit !== undefined) {
      request.limit = input.limit;
    }
    if (input.cursor !== undefined) {
      request.page_token = input.cursor;
    }
    const found = yield* call(listFiles, request).pipe(
      Effect.catchIf(
        (failure): failure is CallFailed => failure instanceof CallFailed,
        (failure) => Effect.fail(driveFailure(failure))
      )
    );
    const archives = found.files
      .filter((file) => ARCHIVE.test(file.name))
      .map((file) => ({
        id: file.id,
        link: file.web_link,
        mime_type: file.mime_type,
        modified_at: file.modified_at,
        name: file.name,
      }));
    const log = yield* EvlogLogger;
    log.set({
      "google-photos": { exports: archives.length, found: found.files.length },
    });
    return {
      archives,
      incomplete: found.incomplete,
      next_cursor: found.next_page_token,
    };
  })
);

export const readExportLive = implement(
  readExport,
  refusing(
    readExport,
    () =>
      new NotOffered({
        capability: "reading inside a Takeout archive",
        route:
          "ranged reads of the archive in Drive: each part is up to 50 GB and connect answers at most most_answer_megabytes (10 by default), so it needs a Range header on connect's requests, or a storage bucket that google-drive serves (iii-hq/workers#2114) read range by range",
        why: "needs_connect",
      })
  )
);
