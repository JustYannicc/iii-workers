// The generated functions: every table builds into contracts, and a call becomes the request
// Atlassian documents. No engine and no Atlassian: the sender records what it is asked.
import assert from "node:assert/strict";

import { request as connectRequest } from "connect/contracts";
import { asSent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { apiFunctions, describedBy, multipart } from "../src/api.ts";
import type { OperationTable } from "../src/api.ts";
import {
  CATALOG_END,
  CATALOG_START,
  catalogLines,
  withCatalog,
} from "../src/catalog.ts";
import { schemasOf } from "../src/schemas.ts";
import { scopeRefusal } from "../src/scopes.ts";
import { tables } from "../src/tables.ts";

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

const sent: unknown[] = [];

/** What connect sends for the request the sender was asked `at`: its template filled in. */
const filled = (at: number) =>
  asSent(
    Schema.decodeUnknownSync(connectRequest.input)({
      ...Schema.decodeUnknownSync(
        Schema.Struct({
          method: Schema.String,
          params: Schema.optionalKey(
            Schema.Record(Schema.String, Schema.String)
          ),
          path: Schema.String,
        })
      )(sent[at]),
      service: "jira",
    })
  ).path;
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

test("every table builds into one function per operation, reads marked readOnly", () => {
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

/** Calls one of Jira's functions, which has to go through. */
const asks = async (name: string, input: Schema.JsonObject) => {
  const made = byName(tables.jira, name);
  const result = await run(made, call(made.spec, input));
  assert.equal(result._tag, "Success", name);
};
test("a read Atlassian takes as a POST says that it only reads, and no other call does", async () => {
  sent.length = 0;
  await asks("get-comments-by-ids", { body: { ids: [1] } });
  await asks("get-issue", { issueIdOrKey: "A-1" });
  await asks("add-comment", { body: {}, issueIdOrKey: "A-1" });
  const Asked = Schema.Struct({
    method: Schema.String,
    reads: Schema.optionalKey(Schema.Boolean),
  });
  assert.deepEqual(
    sent.map((each) => Schema.decodeUnknownSync(Asked)(each)),
    [{ method: "POST", reads: true }, { method: "GET" }, { method: "POST" }]
  );
});

test("a call fills the path, repeats list queries and sends the body as documented", async () => {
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
  // A list Jira documents as repeated goes as the name repeated, in the path's own query; the
  // path parameter and each repeated value go in params, for connect to fill in.
  assert.deepEqual(sent[0], {
    method: "GET",
    params: {
      fields_0: "summary",
      fields_1: "status",
      issueIdOrKey: "PROJ 1",
    },
    path: "/ex/jira/cloud-1/rest/api/3/issue/{issueIdOrKey}?fields={fields_0}&fields={fields_1}",
    query: { expand: "names" },
  });
  assert.equal(
    filled(0),
    "/ex/jira/cloud-1/rest/api/3/issue/PROJ%201?fields=summary&fields=status"
  );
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
    params: { issueIdOrKey: "PROJ-1" },
    path: "/ex/jira/cloud-1/rest/api/3/issue/{issueIdOrKey}",
  });
  assert.equal(filled(1), "/ex/jira/cloud-1/rest/api/3/issue/PROJ-1");
});

const keysOf = async (
  table: OperationTable,
  name: string,
  input: Readonly<Record<string, Schema.Json>>
) => {
  let given: unknown;
  const found = apiFunctions({
    at: (_input, keys) => {
      given = keys;
      return at();
    },
    failure: Refused,
    table,
  }).find((each) => each.spec.id.endsWith(`::${name}`));
  assert.ok(found, name);
  const result = await run(found, call(found.spec, input));
  assert.equal(result._tag, "Success", JSON.stringify(result));
  return given;
};

test("the ids and keys of a path go on the wide event, however a document spells them, and no name", async () => {
  assert.deepEqual(
    await keysOf(tables.confluenceV2, "get-page-content-properties-by-id", {
      "page-id": 7,
      "property-id": 8,
    }),
    { "page-id": "7", "property-id": "8" }
  );
  assert.deepEqual(
    await keysOf(tables.jira, "get-issue-property", {
      issueIdOrKey: "PROJ-1",
      propertyKey: "a.persons.words",
    }),
    { issueIdOrKey: "PROJ-1" }
  );
  assert.deepEqual(
    await keysOf(tables.jira, "get-assigned-permission-scheme", {
      projectKeyOrId: "PROJ",
    }),
    { projectKeyOrId: "PROJ" }
  );
});

test("a POST that only reads, such as a JQL search, is readOnly", () => {
  assert.equal(
    byName(tables.jira, "search-and-reconsile-issues-using-jql-post").spec
      .readOnly,
    true
  );
});

test("an upload is sent as multipart bytes, a part per file", async () => {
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

test("multipart names cannot break out of their header", () => {
  const body = Buffer.from(
    multipart([
      { base64: "", content_type: "text/plain\r\nX: y", name: 'a"\r\nb' },
    ]).base64,
    "base64"
  ).toString();
  assert.match(body, /filename="a___b"/u);
  assert.doesNotMatch(body, /\r\nX: y/u);
});

test("an input that does not match the documented parameters is refused before sending", async () => {
  sent.length = 0;
  const getIssue = byName(tables.jira, "get-issue");
  const result = await run(getIssue, call(getIssue.spec, { fields: 3 }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("every function declares its answer's shape, and a real answer is passed on whole", async () => {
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

/** What the wide event of one call of get-issue says of an answer. */
const saidOf = async (answer: Schema.Json) => {
  next = answer;
  const events: unknown[] = [];
  const getIssue = byName(tables.jira, "get-issue");
  const result = await Effect.runPromise(
    Effect.result(call(getIssue.spec, { issueIdOrKey: "PROJ-1" })).pipe(
      Effect.provide(
        serve(getIssue).pipe(
          Layer.provideMerge(
            testLayer({
              onEvent: (event) => {
                events.push(event);
              },
            })
          )
        )
      )
    )
  );
  next = { ok: true };
  await Effect.runPromise(
    waitFor("the call's wide event", () => events.length > 0)
  );
  assert.ok(result._tag === "Success", String(result));
  return { came: result.success, said: JSON.stringify(events) };
};
test("an answer in another form than documented comes back as it came, and the wide event names the operation alone", async () => {
  const ODD = [
    { fields: { summary: "Roof words" }, id: 10_001, key: "PROJ-1" },
    [{ key: "Roof words" }],
    "Roof words",
  ];
  for (const odd of ODD) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other: every worker of a process writes its events to one place
    const { came, said } = await saidOf(odd);
    assert.deepEqual(came, odd);
    assert.match(said, /"undocumented_answer":"get-issue"/u);
    assert.doesNotMatch(said, /Roof words/u);
  }
  const { said } = await saidOf({ fields: {}, id: "10001", key: "PROJ-1" });
  assert.match(said, /"operation":"get-issue"/u);
  assert.doesNotMatch(said, /undocumented_answer/u);
});

test("an operation that documents no answer answers null", async () => {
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

test("the skill catalog names every generated function, in the lines it is given", () => {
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
  // An agent chooses by this list: what Atlassian takes away is marked, and nothing else.
  const marked = [tables.jira, tables.jiraSoftware].flatMap((table) =>
    table.operations.flatMap((operation) => {
      const id = `\`jira::${table.segment}::${operation.name}\``;
      const isMarked = text.includes(`${id} (deprecated)`);
      assert.equal(
        isMarked,
        describedBy(table, operation).startsWith("Deprecated: "),
        id
      );
      return isMarked ? [id] : [];
    })
  );
  assert.ok(marked.includes("`jira::api::search-for-issues-using-jql`"));
  const skill = `# jira\n\n${CATALOG_START}\nold\n${CATALOG_END}\n`;
  assert.match(withCatalog(skill, [tables.jira], 10), /jira::api::get-issue/u);
});

test("an operation the service's scopes do not cover is refused unsent, naming the scope", async () => {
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

test("an operation only a later right opens asks whether the account has it, before anything is sent", async () => {
  sent.length = 0;
  const asked: (string | undefined)[] = [];
  let has = false;
  const build = (name: string) => {
    const [built] = apiFunctions({
      // The site was chosen while "work" was the default account; another may be by now.
      at: () => at().pipe(Effect.map((site) => ({ ...site, account: "work" }))),
      failure: Refused,
      later: {
        granted: (account) => {
          asked.push(account);
          return has ? Effect.void : Effect.fail(new Refused());
        },
        scopes: ["write:jira-work"],
      },
      refuse: () => new Refused(),
      scopes: ["read:jira-work"],
      table: {
        ...tables.jira,
        operations: tables.jira.operations.filter((op) => op.name === name),
      },
    });
    assert.ok(built, name);
    return built;
  };
  const read = build("get-issue");
  const first = await run(read, call(read.spec, { issueIdOrKey: "PROJ-1" }));
  assert.equal(first._tag, "Success");
  // What every account was granted is not asked about.
  assert.deepEqual(asked, []);
  sent.length = 0;
  const write = build("delete-issue");
  const input = { issueIdOrKey: "PROJ-1" };
  const without = await run(write, call(write.spec, input));
  assert.ok(without._tag === "Failure" && without.failure instanceof Refused);
  assert.deepEqual([asked, sent], [["work"], []]);
  has = true;
  const with_ = await run(write, call(write.spec, input));
  assert.equal(with_._tag, "Success");
  assert.equal(sent.length, 1);
});

test("an operation named in `refused` by its segment is refused unsent with its reason, whatever the scopes", async () => {
  const reasons: string[] = [];
  const getIssueWith = (
    refused: Parameters<typeof apiFunctions>[0]["refused"]
  ) => {
    const [built] = apiFunctions({
      at,
      failure: Refused,
      refuse: (_operation, refusal) => {
        reasons.push(refusal.reason);
        return new Refused();
      },
      ...(refused === undefined ? {} : { refused }),
      scopes: ["read:jira-work"],
      table: {
        ...tables.jira,
        operations: tables.jira.operations.filter(
          (op) => op.name === "get-issue"
        ),
      },
    });
    assert.ok(built);
    return built;
  };
  const reason = {
    reason: "It answers a credential.",
    route: "A secret store.",
  };
  sent.length = 0;
  const refusedOne = getIssueWith({ "api::get-issue": reason });
  const result = await run(
    refusedOne,
    call(refusedOne.spec, { issueIdOrKey: "PROJ-1" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
  assert.deepEqual(reasons, ["It answers a credential."]);
  assert.deepEqual(sent, []);
  // Another table's operation of the same name is not this one.
  const other = getIssueWith({ "agile::get-issue": reason });
  const sentOn = await run(other, call(other.spec, { issueIdOrKey: "PROJ-1" }));
  assert.equal(sentOn._tag, "Success");
  assert.equal(sent.length, 1);
});

test("a field the service withholds is as documented with any JSON in its place", () => {
  // connect answers [withheld] for `fields`, an object in Atlassian's document.
  const answer = { fields: "[withheld]", id: "10001", key: "PROJ-1" };
  const table = {
    ...tables.jira,
    operations: tables.jira.operations.filter((op) => op.name === "get-issue"),
  };
  const fitsWith = (withhold: readonly string[]) =>
    schemasOf(table, { withhold }).map(
      ({ operation }) =>
        operation.documented !== undefined &&
        Schema.is(operation.documented)(answer)
    );
  assert.deepEqual(fitsWith([]), [false]);
  assert.deepEqual(fitsWith(["fields"]), [true]);
});

/** create-issue alone, refusing with the reason it is given, sent with `withhold` as the service's. */
const createIssueWithheld = (
  withhold: Parameters<typeof apiFunctions>[0]["withhold"],
  reasons: string[]
) => {
  const [built] = apiFunctions({
    at,
    failure: Refused,
    refuse: (_operation, refusal) => {
      reasons.push(refusal.reason);
      return new Refused();
    },
    table: {
      ...tables.jira,
      operations: tables.jira.operations.filter(
        (op) => op.name === "create-issue"
      ),
    },
    ...(withhold === undefined ? {} : { withhold }),
  });
  assert.ok(built);
  return built;
};

test("a body carrying a credential the service withholds is refused unsent, naming it", async () => {
  const reasons: string[] = [];
  const body = {
    fields: { project: { key: "PROJ" }, properties: [{ apiKey: "k-1" }] },
  };
  sent.length = 0;
  const refusing = createIssueWithheld(["apiKey"], reasons);
  const result = await run(refusing, call(refusing.spec, { body }));
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
  assert.match(reasons[0] ?? "", /carries apiKey, a credential/u);
  assert.deepEqual(sent, []);
  // Withheld on this endpoint by path: refused all the same.
  const here = createIssueWithheld(
    [{ fields: ["apiKey"], path: "/ex/jira/*/rest/api/3/issue" }],
    reasons
  );
  const refusedHere = await run(here, call(here.spec, { body }));
  assert.ok(
    refusedHere._tag === "Failure" && refusedHere.failure instanceof Refused
  );
  assert.deepEqual(sent, []);
  // Withheld only on another endpoint: this one sends it.
  const elsewhere = createIssueWithheld(
    [{ fields: ["apiKey"], path: "/ex/jira/*/rest/api/3/webhook" }],
    reasons
  );
  const sentOn = await run(elsewhere, call(elsewhere.spec, { body }));
  assert.equal(sentOn._tag, "Success");
  assert.equal(sent.length, 1);
});

test("a path value of '', '.' or '..' is refused unsent: it would reach another address", async () => {
  sent.length = 0;
  const deleteComment = byName(tables.jira, "delete-comment");
  for (const id of ["..", ".", "%2e%2E", ""]) {
    // oxlint-disable-next-line no-await-in-loop -- one value after the other keeps the failure readable
    const result = await run(
      deleteComment,
      call(deleteComment.spec, { id, issueIdOrKey: "PROJ-1" })
    );
    assert.equal(result._tag, "Failure", id);
  }
  assert.deepEqual(sent, []);
});

test("a multipart upload sends its form fields as text parts beside the files", async () => {
  sent.length = 0;
  const createAttachment = byName(tables.confluenceV1, "create-attachment");
  await run(
    createAttachment,
    call(createAttachment.spec, {
      files: [
        {
          base64: Buffer.from("hi").toString("base64"),
          content_type: "text/plain",
          name: "a.txt",
        },
      ],
      form: { comment: "first", minorEdit: "true" },
      id: "1001",
    })
  );
  const { bytes } = Schema.decodeUnknownSync(
    Schema.Struct({
      bytes: Schema.Struct({
        base64: Schema.String,
        content_type: Schema.String,
      }),
    })
  )(sent[0]);
  const text = Buffer.from(bytes.base64, "base64").toString();
  assert.match(text, /name="minorEdit"\r\n\r\ntrue\r\n/u);
  assert.match(text, /name="comment"\r\n\r\nfirst\r\n/u);
  assert.match(text, /name="file"; filename="a.txt"/u);
  // A multipart body of form fields only takes no files (Jira's column settings).
  const setColumns = tables.jira.operations.find(
    (op) => op.name === "set-user-columns"
  );
  assert.ok(setColumns?.input.properties?.form);
  assert.equal(setColumns.input.properties.files, undefined);
});

test("an allOf in an answer may be null as a whole, as Atlassian sends it", async () => {
  next = { changelog: null, id: "10001", key: "PROJ-1", operations: null };
  const getIssue = byName(tables.jira, "get-issue");
  const result = await run(
    getIssue,
    call(getIssue.spec, { issueIdOrKey: "PROJ-1" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, next);
  next = { ok: true };
});

test("an operation answering a file goes through the download, and is refused without one", async () => {
  const downloads: unknown[] = [];
  const withDownload = () =>
    Effect.succeed({
      download: (request: unknown) =>
        Effect.sync(() => {
          downloads.push(request);
          return { base64: "aGk=", content_type: "image/png" };
        }),
      root: "/ex/jira/cloud-1",
      send: () => Effect.succeed(null),
    });
  const table = {
    ...tables.jira,
    operations: tables.jira.operations.filter(
      (op) => op.name === "get-attachment-thumbnail"
    ),
  };
  const [thumbnail] = apiFunctions({
    at: withDownload,
    failure: Refused,
    table,
  });
  assert.ok(thumbnail);
  const result = await run(thumbnail, call(thumbnail.spec, { id: "10" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    base64: "aGk=",
    content_type: "image/png",
  });
  assert.equal(downloads.length, 1);
  const [without] = apiFunctions({
    at,
    failure: Refused,
    refuse: () => new Refused(),
    table,
  });
  assert.ok(without);
  const refused = await run(without, call(without.spec, { id: "10" }));
  assert.ok(refused._tag === "Failure" && refused.failure instanceof Refused);
});

const find = (table: OperationTable, name: string) => {
  const found = table.operations.find((op) => op.name === name);
  assert.ok(found, name);
  return found;
};

test("the source's overrides hold: a heartbeat ping is a write, an AQL search a read, an understated delete needs its scope", () => {
  assert.equal(
    find(tables.jiraServiceManagementOps, "ping-heartbeat").effect,
    "write"
  );
  assert.equal(find(tables.assets, "objects-by-aql").effect, "read");
  assert.equal(find(tables.jira, "bulk-fetch-issues").effect, "read");
  const deletes = tables.jiraServiceManagementOps.operations.filter(
    (op) => op.operationId === "deleteGlobalPolicies"
  );
  assert.equal(deletes.length, 2);
  for (const each of deletes) {
    assert.equal(
      scopeRefusal(
        each,
        ["read:ops-config:jira-service-management"],
        "x"
      )?.reason.includes("delete:ops-config"),
      true
    );
  }
  // Ids Atlassian repeats in a document are told apart by their area, not their order.
  assert.ok(
    tables.jiraServiceManagementOps.operations.every(
      (op) => !/-delete-delete/u.test(op.name)
    )
  );
});
