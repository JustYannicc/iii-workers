// Every download hands on the file as it is, whatever is in it: connect does so only where the service's
// description names the path, and connect/testing holds the worker to that.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import { tables } from "atlassian/tables";
import { withConnect } from "connect/testing";
import { Effect, Layer, Option, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGetAttachmentThumbnailById,
  apiV1DownloadAttatchment,
  downloadAttachment,
} from "../src/contracts.ts";
import { served } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const SITE = {
  id: "c0ffee00-0000-4000-8000-000000000001",
  name: "example",
  url: "https://example.atlassian.net",
};
const functions = served.pipe(
  Layer.provide(
    Layer.mergeAll(
      settings.of({
        default_site: "",
        due_limit: 1000,
        event_accounts: [],
        event_attempts: 5,
        page_size: 25,
        poll_seconds: 60,
      }),
      Layer.succeed(
        SiteLookup,
        SiteLookup.of({
          list: () => Effect.succeed([SITE]),
          resolve: () => Effect.succeed({ account: "work", site: SITE }),
        })
      ),
      Layer.succeed(
        TenantLookup,
        TenantLookup.of({ cloudId: () => Effect.succeed(Option.some(SITE.id)) })
      )
    )
  )
);

/** A page, and JSON with a name connect withholds elsewhere: each could be read as an answer. */
const FILES = [
  ["a page", "<!doctype html>\n<p>Q3 plan</p>\n", "text/html"],
  [
    "JSON",
    '{\n  "mediaToken": "of a test",\n  "price": 1.10\n}\n',
    "application/json",
  ],
] as const;

const asFile = Schema.decodeUnknownSync(
  Schema.Struct({ base64: Schema.String })
);
const DOWNLOADS = [
  call(downloadAttachment, { id: "att9" }),
  call(apiV1DownloadAttatchment, { attachmentId: "att9", id: "1001" }),
  call(apiGetAttachmentThumbnailById, { id: "att9" }),
];

for (const [what, text, content_type] of FILES) {
  test(`${what} comes down as it is by every download`, async () => {
    for (const download of DOWNLOADS) {
      const { run, sent } = withConnect(
        functions,
        ({ answer }) => ({
          body:
            answer === "base64"
              ? Buffer.from(text).toString("base64")
              : { id: "att9", pageId: "1001", title: "plan" },
          content_type: answer === "base64" ? content_type : null,
          status: 200,
        }),
        { service: service.service }
      );
      // oxlint-disable-next-line no-await-in-loop -- one worker at a time
      const result = await run(download);
      const { path } = sent.at(-1) ?? {};
      assert.ok(result._tag === "Success", `${path}: ${String(result)}`);
      const { base64 } = asFile(result.success);
      assert.equal(Buffer.from(base64, "base64").toString("utf-8"), text, path);
    }
  });
}

test("no operation that answers with a file is left out", () => {
  const { auth } = service.service;
  const scopes = auth.type === "oauth2" ? auth.scopes : [];
  const files = [tables.confluenceV1, tables.confluenceV2].flatMap(
    ({ operations }) => operations.filter(({ file }) => file)
  );
  assert.deepEqual(files.map(({ name }) => name).toSorted(), [
    "download-attatchment",
    // Never sent: it needs a scope the service does not ask for.
    "export-audit-records",
    "get-attachment-thumbnail-by-id",
  ]);
  assert.ok(!scopes.includes("read:audit-log:confluence"));
});
