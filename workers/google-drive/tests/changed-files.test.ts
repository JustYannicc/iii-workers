// A file in which connect changed something is handed on saying so, and never uploaded again: Drive would
// then have the changed one. What is uploaded again is what Drive itself answered.
import assert from "node:assert/strict";

import { given } from "connect/service";
import { refusedWith, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, serve, waitFor } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import {
  downloadFile,
  downloadRevision,
  replaceFile,
  restoreRevision,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { served } from "./harness.ts";

const TEXT = "a,b\n";
const TYPE = "text/plain";
const MADE_AT = "2026-12-24T09:00:00.000Z";
const SESSION = "s_1";
const fromSession = { metadata: { __harness_session: SESSION } };
const named = (id: string) => ({
  id,
  mime_type: TYPE,
  name: `${id}.txt`,
  size: String(TEXT.length),
});

const base64 = (text: string) => Buffer.from(text).toString("base64");

/**
 * Drive whose files come as they are, or `blanked`, each version said to be of `size`; `part`,
 * `headers` and `status` are what a download answers instead of the whole file.
 */
const drive = ({
  blanked,
  headers,
  part = TEXT,
  size,
  status = 200,
}: {
  readonly blanked?: true;
  readonly headers?: Readonly<Record<string, string>>;
  readonly part?: string;
  readonly size?: string;
  readonly status?: number;
} = {}) => {
  const events: unknown[] = [];
  const gate = new GateStandIn();
  const world = withConnect(
    Layer.merge(served, serve(gate.consume)),
    ({ answer, path }: Sent): Answer => {
      if (answer === "base64") {
        return {
          ...given({ blanked, headers }),
          body: base64(part),
          content_type: TYPE,
          status,
        };
      }
      const id = path.split("/")[4] ?? "";
      const about = path.includes("/revisions/")
        ? {
            id: "r1",
            mimeType: TYPE,
            modifiedTime: MADE_AT,
            ...given({ size }),
          }
        : {
            id,
            mimeType: TYPE,
            modifiedTime: MADE_AT,
            name: `${id}.txt`,
            ownedByMe: true,
            shared: false,
            size: String(TEXT.length),
          };
      return { body: about, status: 200 };
    },
    {
      caller: { worker: "harness" },
      onEvent: (event) => {
        events.push(event);
      },
      service: service.service,
    }
  );
  /** The wide event says whether the file was changed on the way. */
  const said = async (changed: boolean) => {
    await Effect.runPromise(
      waitFor("what the wide event says of the file", () =>
        JSON.stringify(events).includes(`"file_changed":${changed}`)
      )
    );
  };
  return { ...world, gate, said };
};
const written = (sent: readonly Sent[]) =>
  sent.filter(({ method }) => method !== "GET");

const RESTORE = {
  file_id: "file",
  file_name: "file.txt",
  id: "r1",
  mime_type: TYPE,
  modified_at: MADE_AT,
};

for (const [what, version] of [
  ["something was changed in it", { blanked: true }],
  ["its size is another than Drive says", { size: "5" }],
] as const) {
  test(`a version is not restored when ${what}`, async () => {
    const { gate, run, said, sent } = drive(version);
    gate.allow(restoreRevision, RESTORE, SESSION);
    const refused = await run(call(restoreRevision, RESTORE, fromSession));
    assert.ok(refused._tag === "Failure");
    assert.equal(refusedWith(refused.failure)?.status, 409);
    assert.match(String(refused.failure), /Manage versions.*nothing was done/u);
    assert.deepEqual(written(sent), []);
    await said(true);
  });
}

test("a version is restored as it is, whether Drive says its size or not", async () => {
  for (const version of [{}, { size: String(TEXT.length) }]) {
    const { gate, run, sent } = drive(version);
    gate.allow(restoreRevision, RESTORE, SESSION);
    // oxlint-disable-next-line no-await-in-loop -- one Drive at a time
    const done = await run(call(restoreRevision, RESTORE, fromSession));
    assert.equal(done._tag, "Success");
    assert.equal(written(sent)[0]?.body_base64, base64(TEXT));
  }
});

test("content in which something was changed makes no new version", async () => {
  const { gate, run, said, sent } = drive({ blanked: true });
  const input = {
    file: named("report"),
    from: named("from"),
  };
  gate.allow(replaceFile, input, SESSION);
  const refused = await run(call(replaceFile, input, fromSession));
  assert.ok(refused._tag === "Failure");
  assert.equal(refusedWith(refused.failure)?.status, 409);
  assert.match(String(refused.failure), /byte for byte.*nothing was done/u);
  assert.deepEqual(written(sent), []);
  await said(true);
});

test.each([301, 302, 303, 307, 308])(
  "a redirect with %i in the place of the bytes makes no new version",
  async (status) => {
    const { gate, run, sent } = drive({
      headers: { location: "https://files.example.com/made-up" },
      status,
    });
    const input = { file: named("report"), from: named("from") };
    gate.allow(replaceFile, input, SESSION);
    gate.allow(restoreRevision, RESTORE, SESSION);
    for (const asked of [
      call(replaceFile, input, fromSession),
      call(restoreRevision, RESTORE, fromSession),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one gate, in order.
      const refused = await run(asked);
      assert.ok(refused._tag === "Failure");
      assert.equal(refusedWith(refused.failure)?.status, status);
    }
    const bytes = sent.filter(({ answer }) => answer === "base64");
    assert.deepEqual(
      bytes.map(({ redirects }) => redirects),
      ["none", "none"]
    );
    assert.deepEqual(written(sent), []);
  }
);

test("a file and an earlier version say that something in them was changed, and only then", async () => {
  for (const blanked of [true, undefined] as const) {
    for (const download of [
      call(downloadFile, { id: "a_file" }),
      call(downloadRevision, { file_id: "a_file", id: "r1" }),
    ]) {
      const { run, said } = drive(given({ blanked }));
      // oxlint-disable-next-line no-await-in-loop -- one Drive at a time
      const result = await run(download);
      assert.ok(result._tag === "Success", String(result));
      assert.equal(result.success.blanked, blanked);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await said(blanked === true);
    }
  }
});

test("a part in which something was changed fails saying so, whatever is left of its length", async () => {
  // Drive sent bytes 1 to 3; two of the three came back.
  const headers = { "content-range": `bytes 1-3/${TEXT.length}` };
  const range = { length: 3, offset: 1 };
  const changed = drive({ blanked: true, headers, part: "b\n" });
  const refused = await changed.run(
    call(downloadFile, { id: "a_file", range })
  );
  assert.ok(refused._tag === "Failure");
  assert.match(String(refused.failure), /something in the part was changed/u);
  await changed.said(true);
  const whole = drive({ headers, part: TEXT.slice(1) });
  const done = await whole.run(call(downloadFile, { id: "a_file", range }));
  assert.ok(done._tag === "Success", String(done));
  assert.equal(done.success.base64, base64(TEXT.slice(1)));
  await whole.said(false);
});
