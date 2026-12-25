// Every download hands on the file as it is, whatever is in it: connect does so only where the service's
// description names the path, and connect/testing holds the worker to that.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import { withConnect } from "connect/testing";
import { Effect, Layer, Option, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGetAttachmentContent,
  apiGetAttachmentThumbnail,
  downloadAttachment,
  opsExportOnCalls,
  opsExportTimeline,
} from "../src/contracts.ts";
import { served } from "../src/functions.ts";
import { service, TABLES } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const SITE = {
  id: "c0ffee00-0000-4000-8000-000000000001",
  name: "example",
  url: "https://example.atlassian.net",
};

// The site lookup answers the one site at once, so the requests sent are the function's own.
const sites = Layer.mergeAll(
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
);

const functions = served.pipe(
  Layer.provide(
    Layer.mergeAll(settings.of({ default_site: "", page_size: 25 }), sites)
  )
);

/** A page, and JSON with a name connect withholds elsewhere: each could be read as an answer. */
const FILES = [
  ["a page", "<!doctype html>\n<p>Q3 plan</p>\n", "text/html"],
  [
    "JSON",
    '{\n  "apiKey": "of a test",\n  "price": 1.10\n}\n',
    "application/json",
  ],
] as const;

const asFile = Schema.decodeUnknownSync(
  Schema.Struct({ base64: Schema.String })
);
const DOWNLOADS = [
  call(downloadAttachment, { attachment_id: "55", key: "HELP-12" }),
  call(downloadAttachment, {
    attachment_id: "55",
    key: "HELP-12",
    thumbnail: true,
  }),
  call(apiGetAttachmentContent, { attachmentId: 55, issueIdOrKey: "HELP-12" }),
  call(apiGetAttachmentThumbnail, {
    attachmentId: 55,
    issueIdOrKey: "HELP-12",
  }),
  call(opsExportTimeline, { scheduleId: "s-1" }),
  call(opsExportOnCalls, { userIdentifier: "ada@example.com" }),
];

for (const [what, text, content_type] of FILES) {
  test(`${what} comes down as it is by every download`, async () => {
    for (const download of DOWNLOADS) {
      const { run, sent } = withConnect(
        functions,
        {
          body: Buffer.from(text).toString("base64"),
          content_type,
          status: 200,
        },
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
  const files = TABLES.flatMap(({ operations }) =>
    operations.filter(({ file }) => file)
  );
  assert.deepEqual(files.map(({ name }) => name).toSorted(), [
    "export-on-calls",
    "export-timeline",
    "get-attachment-content",
    "get-attachment-thumbnail",
    // Never sent: it needs a scope the service does not ask for.
    "icon-load-image",
  ]);
  assert.ok(!scopes.includes("read:cmdb-icon:jira"));
});
