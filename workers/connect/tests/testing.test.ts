// The stand-in service workers test against holds them to what connect would do.
import assert from "node:assert/strict";

import { Cause, Effect, Layer, Option, Schema } from "effect";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { test } from "vitest";

import { request, SignInRequired } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import {
  defineService,
  googleErrors,
  ServiceRefused,
  suites,
} from "../src/kit.ts";
import { wentTo, withConnect, refusedWith } from "../src/testing.ts";
import type { Sent } from "../src/testing.ts";

const notes = defineService({
  api: {
    base_url: "https://api.notes.example.com",
    failed: { equals: false, field: "ok" },
  },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  errors: { at: "/error", codes: ["note_not_found"] },
  id: "notes",
  name: "Notes",
});

const read = defineFunction({
  description: "Reads one note.",
  error: notes.Failure,
  id: "notes::notes::get",
  input: Schema.Struct({ path: Schema.String }),
  output: Schema.Unknown,
});
const functions = serve(
  implement(read, ({ path }) => notes.send({ method: "GET", path }))
);

test("a description connect would refuse fails the test at once", () => {
  assert.throws(
    () =>
      withConnect(
        functions,
        { body: {}, status: 200 },
        {
          service: {
            ...notes.service,
            api: { base_url: "http://plain.example.com" },
          },
        }
      ),
    /connect would refuse this description: an address it names is not an HTTPS address/u
  );
});

test("a path connect would not send fails as it would on the engine", async () => {
  const { run } = withConnect(
    functions,
    { body: {}, status: 200 },
    {
      service: notes.service,
    }
  );
  const result = await run(
    call(read, { path: "//elsewhere.example.com/x" }).pipe(Effect.exit)
  );
  assert.ok(result._tag === "Success" && result.success._tag === "Failure");
});

test("a 200 the description calls a failure reaches the function as a refusal", async () => {
  const { run } = withConnect(
    functions,
    { body: { error: "note_not_found", ok: false }, status: 200 },
    { service: notes.service }
  );
  const result = await run(call(read, { path: "/v1/notes/1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // Its declared code, and connect's words for the status: never the service's own message.
  assert.deepEqual(refusedWith(result.failure), {
    code: "note_not_found",
    status: 400,
  });
  assert.equal(
    result.failure.message,
    "Notes answered HTTP 400 (note_not_found): did not accept the request"
  );
});

test("connect's own failures can be the answer", async () => {
  const { run } = withConnect(
    functions,
    new SignInRequired({
      account: "work",
      reason: "The key was refused.",
      service: "notes",
      sign_in_url: "https://engine.example.com/connect/start?service=notes",
    }),
    { service: notes.service }
  );
  const result = await run(call(read, { path: "/v1/notes/1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
});

test("a download the service refuses says how by its code, though the answer came as base64, never in its words", async () => {
  const file = defineFunction({
    description: "Reads one file's bytes.",
    error: notes.Failure,
    id: "notes::files::read",
    input: Schema.Struct({ path: Schema.String }),
    output: Schema.Unknown,
  });
  const { run } = withConnect(
    serve(
      implement(file, ({ path }) => notes.download({ method: "GET", path }))
    ),
    {
      body: Buffer.from(JSON.stringify({ error: "quota exceeded" })).toString(
        "base64"
      ),
      status: 403,
    },
    { service: notes.service }
  );
  const result = await run(call(file, { path: "/files/1" }).pipe(Effect.flip));
  assert.ok(
    result._tag === "Success" && result.success instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.success), { code: "other", status: 403 });
  assert.doesNotMatch(result.success.message, /quota/u);
});

const byTitle = defineFunction({
  description: "Reads one note by its title.",
  error: notes.Failure,
  id: "notes::notes::by-title",
  input: Schema.Struct({ params: Schema.Record(Schema.String, Schema.String) }),
  output: Schema.Unknown,
});
const titled = serve(
  implement(byTitle, ({ params }) =>
    notes.send({ method: "GET", params, path: "/v1/notes/{title}" })
  )
);

test("a templated path is filled in as connect fills it, and recorded and answered filled in", async () => {
  const { run, sent } = withConnect(
    titled,
    (asked) => ({ body: { path: asked.path }, status: 200 }),
    { service: notes.service }
  );
  const result = await run(
    call(byTitle, { params: { title: "a note/with words" } })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(result.success, {
    path: "/v1/notes/a%20note%2Fwith%20words",
  });
  assert.deepEqual(
    sent.map((each) => [each.path, "params" in each]),
    [["/v1/notes/a%20note%2Fwith%20words", false]]
  );
});

test("a template connect would refuse is recorded as asked and fails as it would on the engine", async () => {
  const { run, sent } = withConnect(titled, { body: {}, status: 200 });
  const result = await run(
    call(byTitle, { params: { other: "x" } }).pipe(Effect.exit)
  );
  assert.ok(result._tag === "Success" && result.success._tag === "Failure");
  // Recorded as asked, as a path connect refuses is, and answered with the refusal.
  assert.deepEqual(
    sent.map((each) => each.path),
    ["/v1/notes/{title}"]
  );
});

const suffixed = serve(
  implement(byTitle, ({ params }) =>
    notes.send({ method: "POST", params, path: "/v1/notes/{title}{suffix}" })
  )
);

test("two placeholders side by side are refused, though connect would send them", async () => {
  const { run, sent } = withConnect(suffixed, { body: {}, status: 200 });
  const result = await run(
    call(byTitle, { params: { suffix: "/archive", title: "n1" } }).pipe(
      Effect.exit
    )
  );
  assert.ok(result._tag === "Success" && result.success._tag === "Failure");
  assert.match(String(result.success.cause), /side by side/u);
  assert.deepEqual(sent.map(wentTo), ["POST /v1/notes/{title}{suffix}"]);
});

test("a plain path without params is sent as given, braces and all, as connect sends it", async () => {
  const { run, sent } = withConnect(functions, { body: {}, status: 200 });
  const result = await run(call(read, { path: "/v1/notes/{a}{b}" }));
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(sent.map(wentTo), ["GET /v1/notes/{a}{b}"]);
});

test("wentTo gives the method, the filled-in path and the query sorted by name", () => {
  const requests: readonly Sent[] = [
    { method: "GET", path: "/v1/notes/a%2Fb", service: "notes" },
    {
      method: "GET",
      path: "/v1/notes",
      query: { q: "a b+c", limit: "5" },
      service: "notes",
    },
    {
      method: "DELETE",
      path: "/v1/notes?tag=x",
      query: { all: "true" },
      service: "notes",
    },
  ];
  assert.deepEqual(requests.map(wentTo), [
    "GET /v1/notes/a%2Fb",
    "GET /v1/notes?limit=5&q=a+b%2Bc",
    "DELETE /v1/notes?tag=x&all=true",
  ]);
});

test("a request without params reaches connect exactly as before: no params key, the path as given", async () => {
  const seen: (typeof request.input.Type)[] = [];
  const connect = serve(
    implement(request, (input) =>
      Effect.sync(() => {
        seen.push(input);
        return { account: "work", body: {}, status: 200 };
      })
    ),
    implement(read, ({ path }) =>
      notes.send({ method: "GET", path, query: { limit: 5 } })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(read, { path: "/v1/notes/a%20b" })).pipe(
      Effect.provide(connect.pipe(Layer.provideMerge(testLayer())))
    )
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(seen, [
    {
      method: "GET",
      path: "/v1/notes/a%20b",
      query: { limit: "5" },
      service: "notes",
    },
  ]);
});

const portal: Service = {
  api: {
    base_url: "https://portal.sso.{region}.amazonaws.com",
    pass_headers: ["mcp-session-id"],
    send_headers: ["mcp-session-id"],
    signed: [
      {
        base_url: "https://signed.example.com",
        name: "mcp",
        region: "us-east-1",
        service: "aws-mcp",
      },
    ],
  },
  auth: { scopes: ["sso:account:access"], type: "aws_identity_center" },
  id: "aws",
  name: "AWS",
  site: {
    example: "example.awsapps.com",
    kind: "host",
    name: "AWS access portal",
    region: "Identity Center region",
  },
};

const signedCall = defineFunction({
  description: "Sends one signed request as a role.",
  error: request.error,
  id: "aws::signed",
  input: Schema.Struct({
    header: Schema.String,
    origin: Schema.String,
  }),
  output: Schema.Int,
});
const signedFunctions = serve(
  implement(signedCall, ({ header, origin }) =>
    call(request, {
      headers: { [header]: "s1" },
      method: "POST",
      path: "/mcp",
      service: "aws",
      sign: {
        account_id: "123456789012",
        origin,
        role: "ReadOnly",
        wait_seconds: 5,
      },
    }).pipe(
      Effect.map(({ status }) => status),
      Effect.catchTag("CallFailed", Effect.die)
    )
  )
);

test("a signed request is held to the origins and headers the description declares", async () => {
  const { run, sent } = withConnect(
    signedFunctions,
    { body: "event: message", status: 200 },
    { service: portal }
  );
  const kept = await run(
    call(signedCall, { header: "mcp-session-id", origin: "mcp" })
  );
  const header = await run(
    call(signedCall, { header: "x-amz-security-token", origin: "mcp" }).pipe(
      Effect.exit
    )
  );
  const origin = await run(
    call(signedCall, { header: "mcp-session-id", origin: "elsewhere" }).pipe(
      Effect.exit
    )
  );
  assert.ok(kept._tag === "Success" && kept.success === 200);
  assert.ok(header._tag === "Success" && header.success._tag === "Failure");
  assert.ok(origin._tag === "Success" && origin.success._tag === "Failure");
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[0]?.sign?.origin, "mcp");
});

/** A service that puts its code in different places on different routes, some as numbers. */
const leave = defineService({
  api: { base_url: "https://api.leave.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  errors: {
    at: ["/response/errors/0/code", "/response/errors/code", "/code"],
    codes: ["7109", "8008"],
  },
  id: "leave",
  name: "Leave",
});

const apply = defineFunction({
  description: "Applies for a leave.",
  error: leave.Failure,
  id: "leave::apply",
  input: Schema.Struct({ path: Schema.String }),
  output: Schema.Unknown,
});

const refusedBy = async (body: Schema.Json) => {
  const { run } = withConnect(
    serve(implement(apply, ({ path }) => leave.send({ method: "POST", path }))),
    { body, status: 400 },
    { service: leave.service }
  );
  const result = await run(
    call(apply, { path: "/v1/leave" }).pipe(Effect.flip)
  );
  return result._tag === "Success" ? refusedWith(result.success) : undefined;
};

test("a numeric code counts as its digits, read at whichever declared place holds one", async () => {
  assert.deepEqual(
    await refusedBy({ response: { errors: [{ code: 7109, message: "x" }] } }),
    { code: "7109", status: 400 }
  );
  assert.deepEqual(await refusedBy({ response: { errors: { code: 8008 } } }), {
    code: "8008",
    status: 400,
  });
  assert.deepEqual(await refusedBy({ code: 9999 }), {
    code: "other",
    status: 400,
  });
  // A place holding a code the description does not declare is passed over for the next.
  assert.deepEqual(
    await refusedBy({ code: 8008, response: { errors: [{ code: 1234 }] } }),
    { code: "8008", status: 400 }
  );
  assert.deepEqual(await refusedBy({ message: "no code here" }), {
    code: "other",
    status: 400,
  });
});

/** A service on Google's refusals, as `suites.google` gives every Google service. */
const googly = defineService({
  api: { base_url: "https://googly.googleapis.example.com" },
  auth: { in: "header", name: "x-goog-api-key", type: "api_key" },
  errors: googleErrors,
  id: "googly",
  name: "Googly",
});

const googlyWrite = defineFunction({
  description: "Writes something at Googly.",
  error: googly.Failure,
  id: "googly::write",
  input: Schema.Struct({ path: Schema.String }),
  output: Schema.Unknown,
});

const googleRefused = async (body: Schema.Json) => {
  const { run } = withConnect(
    serve(
      implement(googlyWrite, ({ path }) =>
        googly.send({ method: "POST", path })
      )
    ),
    { body, status: 403 },
    { service: googly.service }
  );
  const result = await run(
    call(googlyWrite, { path: "/v1/things" }).pipe(Effect.flip)
  );
  return result._tag === "Success" ? refusedWith(result.success) : undefined;
};

/** One of Google's services, whose API somebody has to switch on for the app. */
const mail = defineService(
  suites.google({
    base_url: "https://gmail.googleapis.com",
    id: "gmail",
    name: "Gmail",
    scopes: ["https://mail.google.com/"],
  })
);
const mailRead = defineFunction({
  description: "Reads mail.",
  error: mail.Failure,
  id: "mail::read",
  input: Schema.Struct({}),
  output: Schema.Unknown,
});

test.for([
  ["SERVICE_DISABLED", { details: [{ reason: "SERVICE_DISABLED" }] }],
  ["accessNotConfigured", { errors: [{ reason: "accessNotConfigured" }] }],
] as const)(
  "a worker told %s says that the API is switched off, not that the account may not",
  async ([code, error]) => {
    const { run } = withConnect(
      serve(
        implement(mailRead, () =>
          mail.send({ method: "GET", path: "/gmail/v1/x" })
        )
      ),
      {
        body: { error: { ...error, status: "PERMISSION_DENIED" } },
        status: 403,
      },
      { service: mail.service }
    );
    const result = await run(call(mailRead, {}).pipe(Effect.flip));
    assert.ok(result._tag === "Success");
    const { success: failed } = result;
    assert.deepEqual(refusedWith(failed), { code, status: 403 });
    assert.ok(failed instanceof ServiceRefused);
    assert.match(failed.reason, /API this needs switched off/u);
  }
);

test("Google's reason wins over its status when it is one a worker acts on, and its message is never read", async () => {
  // A token without the scope, as AIP-193's ErrorInfo says it
  // (https://docs.cloud.google.com/docs/authentication/troubleshoot-adc).
  assert.deepEqual(
    await googleRefused({
      error: {
        code: 403,
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            domain: "googleapis.com",
            reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
          },
        ],
        message: "Request had insufficient authentication scopes.",
        status: "PERMISSION_DENIED",
      },
    }),
    { code: "ACCESS_TOKEN_SCOPE_INSUFFICIENT", status: 403 }
  );
  // A reason no worker acts on, after a detail with none: the status.
  assert.deepEqual(
    await googleRefused({
      error: {
        code: 403,
        details: [
          { "@type": "type.googleapis.com/google.rpc.Help" },
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "BILLING_DISABLED",
          },
        ],
        message: "Googly API has not been used in project 1 before.",
        status: "PERMISSION_DENIED",
      },
    }),
    { code: "PERMISSION_DENIED", status: 403 }
  );
  // An older API's reason, without a status
  // (https://developers.google.com/youtube/v3/docs/errors).
  assert.deepEqual(
    await googleRefused({
      error: {
        code: 403,
        errors: [{ domain: "youtube.quota", reason: "quotaExceeded" }],
        message: "quota",
      },
    }),
    { code: "quotaExceeded", status: 403 }
  );
  assert.deepEqual(
    await googleRefused({
      error: { message: "Request had insufficient authentication scopes." },
    }),
    { code: "other", status: 403 }
  );
});

test.each([true, false])(
  "sendWithHeaders filters and combines headers (service declared: %s)",
  async (declared) => {
    const page = defineFunction({
      description: "Reads one page of notes.",
      error: notes.Failure,
      id: "notes::notes::page",
      input: Schema.Struct({}),
      output: Schema.Unknown,
    });
    const { run } = withConnect(
      serve(
        implement(page, () =>
          notes.sendWithHeaders({ method: "GET", path: "/v1/notes" })
        )
      ),
      {
        body: [{ id: 1 }],
        headers: {
          Link: '<https://api.notes.example.com/v1/notes?page=2>; rel="next"',
          link: '</notes?page=9>; rel="last"',
          "Retry-After": "30",
          "Set-Cookie": "session=abc",
          "X-Api-Key": "key-that-must-not-pass",
          "X-RateLimit-Remaining": "41",
        },
        status: 200,
      },
      declared ? { service: notes.service } : {}
    );
    const result = await run(call(page, {}));
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, {
      body: [{ id: 1 }],
      headers: {
        link: '<https://api.notes.example.com/v1/notes?page=2>; rel="next", </notes?page=9>; rel="last"',
        "retry-after": "30",
        "x-ratelimit-remaining": "41",
      },
    });
  }
);

/** The retry_after a refusal carries for the given Retry-After. */
const waitsFor = async (retryAfter: string) => {
  const { run } = withConnect(
    functions,
    {
      body: { error: "slow down", ok: false },
      headers: { "Retry-After": retryAfter },
      status: 429,
    },
    { service: notes.service }
  );
  const result = await run(call(read, { path: "/v1/notes/1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  return result.failure.retry_after;
};

test("a refusal carries the seconds the service's Retry-After asks for, and only seconds", async () => {
  assert.equal(await waitsFor("30"), 30);
  assert.equal(await waitsFor("Wed, 21 Oct 2026 07:28:00 GMT"), undefined);
});

/** A key service only its own worker reads, through the same kit. */
const vault = defineService({
  api: { base_url: "https://api.vault.example.com" },
  auth: { in: "header", name: "x-api-key", read_by: "owner", type: "api_key" },
  id: "vault",
  name: "Vault",
});

const readVault = defineFunction({
  description: "Reads one item.",
  error: vault.Failure,
  id: "vault::items::get",
  input: Schema.Struct({ path: Schema.String }),
  output: Schema.Unknown,
});

test("a service only its own worker reads is answered for that worker alone, as connect holds it", async () => {
  const owned = serve(
    implement(readVault, ({ path }) => vault.send({ method: "GET", path }))
  );
  const ask = call(request, {
    method: "GET",
    path: "/v1/items",
    service: "vault",
  });
  const own = withConnect(
    owned,
    { body: { ok: true }, status: 200 },
    {
      service: vault.service,
    }
  );
  const asOwner = await own.run(call(readVault, { path: "/v1/items" }));
  assert.ok(asOwner._tag === "Success", String(asOwner));
  const other = withConnect(
    owned,
    { body: { ok: true }, status: 200 },
    {
      caller: { worker: "another-worker" },
      service: vault.service,
    }
  );
  const asOther = await other.run(ask);
  assert.ok(asOther._tag === "Failure");
  assert.equal(asOther.failure._tag, "NotOwner");
  // Refused before anything was recorded.
  assert.deepEqual(other.sent, []);
  // A call the stand-in's engine names no worker for is nobody's either.
  const nobody = await own.run(ask);
  assert.ok(nobody._tag === "Failure");
  assert.equal(nobody.failure._tag, "NotOwner");
  assert.equal(own.sent.length, 1);
});

test.each([
  ["application/json", "json", 401],
  ["Application/Vnd.Notes+JSON; Charset=UTF-8", "json", 401],
  ["application/vnd.api+json", "json", 401],
  ["x-application/json", "json", 200],
  ["application/jsonp", "json", 200],
  ["text/plain", "json", 200],
  [null, "json", 200],
  ["application/json", "base64", 200],
] as const)(
  "the stand-in judges a token refusal in %s requested as %s",
  async (content_type, answer, expected) => {
    const { run } = withConnect(
      functions,
      { body: { error: "invalid_auth" }, content_type, status: 200 },
      {
        service: {
          ...notes.service,
          api: {
            ...notes.service.api,
            token_refused: { field: "error", values: ["invalid_auth"] },
          },
        },
      }
    );
    const result = await run(
      call(request, { answer, method: "GET", path: "/notes", service: "notes" })
    );
    assert.ok(result._tag === "Success");
    assert.equal(result.success.status, expected);
  }
);

// A service whose files are read in parts: a request may carry `range`, and `content-range`
// comes back with the part.
const files = defineService({
  api: {
    base_url: "https://api.files.example.com",
    pass_headers: ["content-range"],
    send_headers: ["range"],
  },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "files",
  name: "Files",
});
const part = defineFunction({
  description: "Reads part of a file.",
  error: files.Failure,
  id: "files::part",
  input: Schema.Struct({ header: Schema.String }),
  output: Schema.Struct({
    base64: Schema.String,
    headers: Schema.Record(Schema.String, Schema.String),
  }),
});
const parts = serve(
  implement(part, ({ header }) =>
    files
      .download({
        headers: { [header]: "bytes=4-7" },
        method: "GET",
        path: "/v1/files/f1",
      })
      .pipe(Effect.map(({ base64, headers }) => ({ base64, headers })))
  )
);

test("a download sends the headers it names and hands back the part's content-range", async () => {
  const { run, sent } = withConnect(
    parts,
    {
      body: Buffer.from("4567").toString("base64"),
      content_type: "application/octet-stream",
      headers: {
        "Content-Range": "bytes 4-7/10",
        "Set-Cookie": "session=abc",
      },
      status: 206,
    },
    { service: files.service }
  );
  const result = await run(call(part, { header: "range" }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    base64: Buffer.from("4567").toString("base64"),
    headers: { "content-range": "bytes 4-7/10" },
  });
  assert.deepEqual(sent[0]?.headers, { range: "bytes=4-7" });
});

test("a header the description does not declare is refused, a fault in the worker", async () => {
  const { run } = withConnect(
    parts,
    { body: "", status: 200 },
    { service: files.service }
  );
  const result = await run(
    call(part, { header: "if-none-match" }).pipe(Effect.exit)
  );
  // connect refuses the name and the kit treats that as a fault: the handler dies, so the
  // caller sees the invocation fail rather than the service refusing.
  assert.ok(result._tag === "Success" && result.success._tag === "Failure");
  const failure = Cause.findErrorOption(result.success.cause);
  assert.ok(
    Option.isSome(failure) &&
      failure.value instanceof CallFailed &&
      failure.value.code === "invocation_failed",
    JSON.stringify(failure)
  );
});

/** A service that lists the fields it objects to, each with a sentence of its own. */
const forms = defineService({
  api: { base_url: "https://api.forms.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "forms",
  name: "Forms",
  refused_fields: "/errors",
});

const fill = defineFunction({
  description: "Fills in a form.",
  error: forms.Failure,
  id: "forms::fill",
  input: Schema.Struct({}),
  output: Schema.Unknown,
});

const objectedTo = async (body: Schema.Json, status = 400) => {
  const { run } = withConnect(
    serve(implement(fill, () => forms.send({ method: "POST", path: "/v1/f" }))),
    { body, status },
    { service: forms.service }
  );
  const result = await run(call(fill, {}).pipe(Effect.flip));
  assert.ok(
    result._tag === "Success" && result.success._tag === "ServiceRefused"
  );
  return result.success;
};

test("a refusal names the fields the service objects to, and nothing it says of them", async () => {
  const refused = await objectedTo({
    errors: {
      customfield_10020: "Ada's secret plan is not one of the choices",
      priority: "Priority 'Ada' is not valid",
    },
  });
  assert.deepEqual(refused.fields, ["customfield_10020", "priority"]);
  assert.match(
    refused.message,
    / It objected to: customfield_10020, priority\.$/u
  );
  assert.doesNotMatch(JSON.stringify(refused) + refused.message, /Ada/u);
  // After a server error nobody can tell whether it was done; both are said.
  const undecided = await objectedTo({ errors: { due: "no" } }, 500);
  assert.match(undecided.message, /It objected to: due\./u);
});

test("a key that is no plain name is left out, and a refusal without any names none", async () => {
  const names = await objectedTo({
    errors: { "Ada Example <ada@example.com>": "x", due: "y", "1st": "z" },
  });
  assert.deepEqual(names.fields, ["due"]);
  const many = Object.fromEntries(
    Array.from({ length: 30 }, (_, index) => [`f${index}`, "x"])
  );
  const cut = await objectedTo({ errors: many });
  assert.equal(cut.fields?.length, 20);
  const without = await Promise.all(
    [{ errors: {} }, { errors: ["due"] }, { errors: "due" }, {}, "due"].map(
      async (body) => await objectedTo(body)
    )
  );
  for (const refused of without) {
    assert.equal(refused.fields, undefined);
    assert.doesNotMatch(refused.message, /objected/u);
  }
});
