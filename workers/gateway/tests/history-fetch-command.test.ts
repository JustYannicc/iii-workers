import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { json, text } from "node:stream/consumers";

import { Schema } from "effect";
import { afterAll, beforeAll, test } from "vitest";

import { event, historyKey } from "./history-fixtures.ts";

const Range = Schema.Struct({ from_ms: Schema.Int, to_ms: Schema.Int });
const Question = Schema.Struct({
  include: Schema.Struct({
    drilldown_preview: Schema.optionalKey(Range),
    events_page: Schema.optionalKey(Schema.Unknown),
  }),
  ...Range.fields,
});
const decode = Schema.decodeUnknownSync(Question);

const portOf = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));
const at = Date.now() - 3_600_000;
const rows = [event(2, at), event(1, at - 1000)];

/** A Manager Plus with these rows, which answers every question for a page with all of its range. */
const manager = createServer((request, response) => {
  void (async () => {
    const asked = decode(await json(request));
    const { from_ms: from, to_ms: to } =
      asked.include.drilldown_preview ?? asked;
    const items = rows.filter(
      ({ timestamp_ms: when }) => from <= when && when < to
    );
    const page = {
      has_more: false,
      items,
      next_before_id: 0,
      next_before_ms: 0,
      total_count: items.length,
    };
    const isKnown = request.headers.authorization === `Bearer ${historyKey}`;
    response.writeHead(isKnown ? 200 : 401, {
      "content-type": "application/json",
    });
    response.end(
      JSON.stringify(
        asked.include.drilldown_preview === undefined
          ? { events: page }
          : { drilldown_preview: page }
      )
    );
  })();
});

const directory = mkdtempSync(path.join(tmpdir(), "gateway-fetch-"));

/** One run of the command, with a data folder of its own. */
const command = async (name: string, origin: string, stdin: string) => {
  const child = spawn(
    process.execPath,
    [path.join(import.meta.dirname, "../src/index.ts"), "history", "fetch"],
    {
      env: {
        GATEWAY_DATA_DIR: path.join(directory, name),
        GATEWAY_HISTORY_ID_KEY: "ab".repeat(32),
        GATEWAY_INSTANCES: JSON.stringify({
          main: { history: { origin, secrets: [] } },
        }),
        // Nothing answers there: with the key in the environment no engine is needed.
        III_URL: "ws://127.0.0.1:9",
        PATH: process.env.PATH,
      },
    }
  );
  child.stdin.end(stdin);
  const [out, error] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "exit"),
  ]);
  return { code: child.exitCode, error, out };
};

type Said = Awaited<ReturnType<typeof command>>;
const said: Partial<Record<"fetched" | "refused" | "incomplete", Said>> = {};

beforeAll(async () => {
  manager.listen(0, "127.0.0.1");
  await once(manager, "listening");
  const url = `http://127.0.0.1:${portOf(manager.address()).port}`;
  const given = {
    adminKey: historyKey,
    historyMaxFileBytes: 1024 ** 3,
    historyRetentionDays: 400,
    instance: "main",
    requestSeconds: 15,
    timeZone: "UTC",
    url,
  };
  const [fetched, refused, incomplete] = await Promise.all([
    command("fetched", url, JSON.stringify(given)),
    command(
      "refused",
      url,
      JSON.stringify({ ...given, adminKey: "another-key" })
    ),
    command("incomplete", url, `{"adminKey":"${historyKey}"`),
  ]);
  Object.assign(said, { fetched, incomplete, refused });
});
afterAll(() => {
  manager.close();
  rmSync(directory, { force: true, recursive: true });
});

test("the command fetches with the key from stdin and says where to and what is there", () => {
  assert.equal(said.fetched?.code, 0, said.fetched?.error);
  assert.match(said.fetched.out, /^2 requests, \S+Z to \S+Z\n$/u);
  assert.match(said.fetched.error, /^Writing to .*history\.sqlite\n$/u);
});

test("a refused key and an unreadable request end it with one line that says why", () => {
  assert.equal(said.refused?.code, 1);
  assert.match(said.refused.error, /refused the admin key/u);
  assert.equal(said.incomplete?.code, 1);
  assert.match(said.incomplete.error, /exactly these fields/u);
});

test("the key is in nothing it says and in no file", () => {
  for (const one of Object.values(said)) {
    assert.ok(!`${one.out}${one.error}`.includes(historyKey));
  }
  const files = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
  assert.ok(files.length > 0);
  for (const file of files) {
    assert.ok(!readFileSync(file).includes(historyKey));
  }
});
