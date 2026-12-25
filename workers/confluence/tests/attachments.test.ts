// Files through the hand-written functions: an upload as Confluence's multipart form, with
// minorEdit and the comment, a second upload of the same name as the next version, and each
// version downloaded with its own name and bytes.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  downloadAttachment,
  ServiceRefused,
  uploadAttachment,
} from "../src/contracts.ts";
import { ok, worker } from "./harness.ts";

const file = (text: string, name = "notes.txt") => ({
  base64: Buffer.from(text).toString("base64"),
  content_type: "text/plain",
  name,
});

/** The text parts of the multipart body a request sent. */
const fieldsOf = (sent: unknown) => {
  const body =
    typeof sent === "object" && sent !== null && "body_base64" in sent
      ? Buffer.from(String(sent.body_base64), "base64").toString("latin1")
      : "";
  const fields: Record<string, string> = {};
  for (const match of body.matchAll(
    /name="(?<name>[^"]+)"\r\n\r\n(?<value>[^\r]*)\r\n/gu
  )) {
    fields[match.groups?.name ?? ""] = match.groups?.value ?? "";
  }
  return fields;
};

test("an upload sends minorEdit, true by default, and the comment as form parts", async () => {
  const { approved, sent } = worker();
  const first = ok(
    await approved(uploadAttachment, {
      names: { space: "Engineering", title: "Release plan" },
      file: file("one"),
      id: "1001",
    })
  );
  assert.equal(sent.at(-1)?.method, "PUT");
  assert.equal(
    sent.at(-1)?.path,
    "/ex/confluence/cloud-1/wiki/rest/api/content/1001/child/attachment"
  );
  assert.deepEqual(fieldsOf(sent.at(-1)), { minorEdit: "true" });
  assert.equal(first.name, "notes.txt");
  assert.equal(first.version, 1);
  const second = ok(
    await approved(uploadAttachment, {
      names: { space: "Engineering", title: "Release plan" },
      comment: "Second draft",
      file: file("two"),
      id: "1001",
      minor_edit: false,
    })
  );
  assert.deepEqual(fieldsOf(sent.at(-1)), {
    comment: "Second draft",
    minorEdit: "false",
  });
  // The same name is the same file, at its next version.
  assert.equal(second.id, first.id);
  assert.equal(second.version, 2);
});

test("a download at a version reads that version's name and bytes", async () => {
  const { approved, confluence, run, sent } = worker();
  const uploaded = ok(
    await approved(uploadAttachment, {
      names: { space: "Engineering", title: "Release plan" },
      file: file("one"),
      id: "1001",
    })
  );
  // Renamed in Confluence since: its second version has another name.
  confluence.pages.get("1001")?.attachments[0]?.versions.push({
    base64: Buffer.from("two").toString("base64"),
    mediaType: "text/plain",
    title: "renamed.txt",
  });
  const current = ok(await run(call(downloadAttachment, { id: uploaded.id })));
  assert.equal(current.name, "renamed.txt");
  assert.equal(Buffer.from(current.base64, "base64").toString(), "two");
  const earlier = ok(
    await run(call(downloadAttachment, { id: uploaded.id, version: 1 }))
  );
  assert.equal(earlier.name, "notes.txt");
  assert.equal(Buffer.from(earlier.base64, "base64").toString(), "one");
  assert.deepEqual(
    sent.slice(-2).map((each) => [each.path.split("/wiki")[1], each.query]),
    [
      [`/api/v2/attachments/${uploaded.id}`, { version: "1" }],
      [
        `/rest/api/content/1001/child/attachment/${uploaded.id}/download`,
        { version: "1" },
      ],
    ]
  );
});

test("Confluence refuses an upload that comes without X-Atlassian-Token", async () => {
  const { approved } = worker({ headers: {} });
  const refused = await approved(uploadAttachment, {
    names: { space: "Engineering", title: "Release plan" },
    file: file("one"),
    id: "1001",
  });
  assert.ok(
    refused._tag === "Failure" &&
      refused.failure instanceof ServiceRefused &&
      refused.failure.status === 403
  );
});
