// A comment's file is handed on as it is, whatever is in it: connect does so only where the service's
// description names the path, and connect/testing holds the worker to that.
import assert from "node:assert/strict";

import { UnexpectedAnswer } from "connect/service";
import { withConnect } from "connect/testing";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { downloadAttachment } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { SETTINGS } from "./harness.ts";

const served = serve(...functions).pipe(Layer.provide(settings.of(SETTINGS)));

/** A page, and JSON with a name connect withholds elsewhere: each could be read as an answer. */
const FILES = [
  ["a page", "<!doctype html>\n<p>Q3 plan</p>\n", "text/html"],
  [
    "JSON",
    '{\n  "access_token": "of a test",\n  "price": 1.10\n}\n',
    "application/json",
  ],
] as const;

/** The worker, with Zendesk's record of attachment 31 and what its address answers with. */
const answering = (
  recorded: string,
  { text, type }: { readonly text: string; readonly type: string },
  ending = ""
) =>
  withConnect(
    served,
    ({ answer }) =>
      answer === "base64"
        ? {
            body: Buffer.from(text).toString("base64"),
            content_type: type,
            status: 200,
          }
        : {
            body: {
              attachment: {
                content_type: recorded,
                content_url: `https://acme.zendesk.com/attachments/token/T0k3n${ending}?name=plan`,
                file_name: "plan",
                id: 31,
                size: text.length,
              },
            },
            status: 200,
          },
    { account: { site: "acme" }, service: service.service }
  );

for (const [what, text, type] of FILES) {
  for (const ending of ["", "/"]) {
    test(`${what} comes down as it is from an address that ends in ${ending === "" ? "its token" : "a slash"}`, async () => {
      const { run } = answering(type, { text, type }, ending);
      const result = await run(call(downloadAttachment, { id: 31 }));
      assert.ok(result._tag === "Success", String(result));
      assert.equal(
        Buffer.from(result.success.base64, "base64").toString("utf-8"),
        text
      );
    });
  }
}

test("a page is not taken for a picture", async () => {
  const [[, text, type]] = FILES;
  const { run } = answering("image/png", { text, type });
  const result = await run(call(downloadAttachment, { id: 31 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer,
    String(result)
  );
});
