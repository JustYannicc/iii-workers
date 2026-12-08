// The generated functions: every table builds into contracts, and a call becomes the request
// Atlassian documents. No engine and no Atlassian: the sender records what it is asked.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { apiFunctions, multipart, scopeRefusal } from "../src/api.ts";
import type { OperationTable } from "../src/api.ts";
import {
  CATALOG_END,
  CATALOG_START,
  catalogLines,
  withCatalog,
} from "../src/catalog.ts";
import { tables } from "../src/tables.ts";

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

const sent: unknown[] = [];
// What the fake Atlassian answers next; `{ ok: true }` unless a test sets it.
let next: unknown = { ok: true };
const at = () =>
  Effect.succeed({
    root: "/ex/jira/cloud-1",
    send: (request: unknown) =>
      Effect.sync(() => {
        sent.push(request);
        return next;
      }),
  });

await test("every table builds into one function per operation, reads marked readOnly", () => {
  for (const [name, table] of Object.entries(tables)) {
    const built = apiFunctions({ at, failure: Refused, table });
    assert.equal(built.length, table.operations.length, name);
    const reads = table.operations.filter((op) => op.effect === "read").length;
    assert.equal(
      built.filter((each) => each.spec.readOnly === true).length,
      reads,
      name
    );
    for (const each of built) {
      assert.match(
        each.spec.id,
        /^[a-z0-9-]+::[a-z0-9-]+::[a-z0-9-]+$/u,
        `${name}: ${each.spec.id}`
      );
    }
  }
});

const byName = (table: OperationTable, name: string) => {
  const found = apiFunctions({ at, failure: Refused, table }).find((each) =>
    each.spec.id.endsWith(`::${name}`)
  );
  assert.ok(found, name);
  return found;
};

const run = async <A, E>(
  implementation: ReturnType<typeof byName>,
  effect: Effect.Effect<A, E, IIIWorker>
) =>
  await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(
        serve(implementation).pipe(Layer.provideMerge(testLayer()))
      )
    )
  );

await test("a call fills the path, joins list queries and sends the body as documented", async () => {
  sent.length = 0;
  const getIssue = byName(tables.jira, "get-issue");
  const result = await run(
    getIssue,
    call(getIssue.spec, {
      expand: "names",
      fields: ["summary", "status"],
      issueIdOrKey: "PROJ 1",
    })
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(sent[0], {
    method: "GET",
    path: "/ex/jira/cloud-1/rest/api/3/issue/PROJ%201",
    query: { expand: "names", fields: "summary,status" },
  });
  const editIssue = byName(tables.jira, "edit-issue");
  assert.equal(editIssue.spec.readOnly, undefined);
  await run(
    editIssue,
    call(editIssue.spec, {
      body: { fields: { summary: "New" } },
      issueIdOrKey: "PROJ-1",
    })
  );
  assert.deepEqual(sent[1], {
    body: { fields: { summary: "New" } },
    method: "PUT",
    path: "/ex/jira/cloud-1/rest/api/3/issue/PROJ-1",
  });
});

await test("a POST that only reads, such as a JQL search, is readOnly", () => {
  assert.equal(
    byName(tables.jira, "search-and-reconsile-issues-using-jql-post").spec
      .readOnly,
    true
  );
});

await test("an upload is sent as multipart bytes, a part per file", async () => {
  sent.length = 0;
  const addAttachment = byName(tables.jira, "add-attachment");
  await run(
    addAttachment,
    call(addAttachment.spec, {
      files: [
        {
          base64: Buffer.from("hello").toString("base64"),
          content_type: "text/plain",
          name: "a.txt",
        },
      ],
      issueIdOrKey: "PROJ-1",
    })
  );
  const request = Schema.decodeUnknownSync(
    Schema.Struct({
      bytes: Schema.Struct({
        base64: Schema.String,
        content_type: Schema.String,
      }),
    })
  )(sent[0]);
  assert.match(request.bytes.content_type, /^multipart\/form-data; boundary=/u);
  const text = Buffer.from(request.bytes.base64, "base64").toString();
  assert.match(text, /name="file"; filename="a.txt"/u);
  assert.match(text, /\r\n\r\nhello\r\n/u);
});

await test("multipart names cannot break out of their header", () => {
  const body = Buffer.from(
    multipart([
      { base64: "", content_type: "text/plain\r\nX: y", name: 'a"\r\nb' },
    ]).base64,
    "base64"
  ).toString();
  assert.match(body, /filename="a___b"/u);
  assert.doesNotMatch(body, /\r\nX: y/u);
});

await test("an input that does not match the documented parameters is refused before sending", async () => {
  sent.length = 0;
  const getIssue = byName(tables.jira, "get-issue");
  const result = await run(getIssue, call(getIssue.spec, { fields: 3 }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

await test("every function declares its answer's shape, and a real answer is passed on whole", async () => {
  for (const table of Object.values(tables)) {
    for (const each of apiFunctions({ at, failure: Refused, table })) {
      const format = Schema.toJsonSchemaDocument(each.spec.output).schema;
      assert.ok(
        ["type", "properties", "$ref", "anyOf", "allOf"].some(
          (key) => key in format
        ),
        `${each.spec.id} answers an untyped schema`
      );
    }
  }
  // Atlassian's answer drifts from its document: nulls where a string is documented, fields it
  // never documented, a fraction where an integer is. All of it comes back.
  next = {
    fields: { summary: null, undocumented: [1, 2] },
    id: "10001",
    key: "PROJ-1",
    names: { summary: "Summary" },
    somethingNew: { nested: true },
  };
  const getIssue = byName(tables.jira, "get-issue");
  const result = await run(
    getIssue,
    call(getIssue.spec, { issueIdOrKey: "PROJ-1" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, next);
  next = { ok: true };
});

await test("an operation that documents no answer answers null", async () => {
  next = "unexpected text";
  const deleteIssue = byName(tables.jira, "delete-issue");
  const result = await run(
    deleteIssue,
    call(deleteIssue.spec, { issueIdOrKey: "PROJ-1" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success, null);
  next = { ok: true };
});

await test("the skill catalog names every generated function, in the lines it is given", () => {
  const lines = catalogLines([tables.jira, tables.jiraSoftware], 24);
  assert.ok(lines.length <= 30, `${lines.length} lines`);
  const text = lines.join("\n");
  for (const table of [tables.jira, tables.jiraSoftware]) {
    for (const operation of table.operations) {
      assert.ok(
        text.includes(`\`jira::${table.segment}::${operation.name}\``),
        operation.name
      );
    }
  }
  const skill = `# jira\n\n${CATALOG_START}\nold\n${CATALOG_END}\n`;
  assert.match(withCatalog(skill, [tables.jira], 10), /jira::api::get-issue/u);
});

await test("an operation the service's scopes do not cover is refused unsent, naming the scope", async () => {
  sent.length = 0;
  const [getIssue] = apiFunctions({
    at,
    failure: Refused,
    refuse: () => new Refused(),
    scopes: ["read:me"],
    table: {
      ...tables.jira,
      operations: tables.jira.operations.filter(
        (op) => op.name === "get-issue"
      ),
    },
  });
  assert.ok(getIssue);
  const result = await run(
    getIssue,
    call(getIssue.spec, { issueIdOrKey: "PROJ-1" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
  assert.deepEqual(sent, []);
  const operation = tables.jira.operations.find(
    (op) => op.name === "get-issue"
  );
  assert.ok(operation);
  assert.equal(scopeRefusal(operation, ["read:jira-work"], "jira"), undefined);
  assert.match(
    scopeRefusal(operation, [], "jira")?.reason ?? "",
    /needs read:jira-work/u
  );
});
