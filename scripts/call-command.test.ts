import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { Cause, Schema } from "effect";
import { beforeAll, test } from "vitest";

import { defineFunction } from "../packages/iii-effect/src/contract.ts";
import { publicInRedactedFailure } from "../packages/iii-effect/src/failure-redaction.ts";
import { wireError } from "../packages/iii-effect/src/wire.ts";
import { runCall } from "./call-command.ts";

const SENTINEL = "sentinel-7f3a-secret-value";
const TRACE_ID = "0123456789abcdef0123456789abcdef";

type Call = (
  functionId: string,
  payload: Schema.Json
) => Promise<Schema.Json | undefined>;

let pnpmCallStatus: number | null | undefined;
let pnpmCallOutput = "";

beforeAll(() => {
  const result = spawnSync(
    "pnpm",
    [
      "call",
      "secrets::set",
      JSON.stringify({ value: SENTINEL }),
      "--show-payload",
    ],
    {
      cwd: path.resolve(import.meta.dirname, ".."),
      encoding: "utf-8",
    }
  );
  pnpmCallStatus = result.status;
  pnpmCallOutput = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
});

const harness = (
  options: {
    readonly call?: Call;
    readonly stdoutIsTTY?: boolean;
  } = {}
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const printed = () => [...stdout, ...stderr].join("\n");
  const result = async (args: readonly string[]) =>
    await runCall(args, {
      call: options.call ?? (async () => await Promise.resolve({ ok: true })),
      runWithSpan: async (_name, run) => await run(TRACE_ID),
      stdoutIsTTY: options.stdoutIsTTY ?? false,
      writeStderr: (line) => {
        stderr.push(line);
      },
      writeStdout: (line) => {
        stdout.push(line);
      },
    });
  return {
    printed,
    result,
    stderr: () => stderr.join("\n"),
    stdout: () => stdout.join("\n"),
  };
};

test("a secrets::set call prints payload keys, including nested paths, but no values", async () => {
  let received: Schema.Json | undefined;
  const output = harness({
    call: async (_functionId, payload) => {
      received = payload;
      return await Promise.resolve({ saved: true });
    },
  });

  assert.equal(
    await output.result([
      "secrets::set",
      JSON.stringify({
        name: "service-key",
        value: SENTINEL,
        settings: { token: SENTINEL },
        recipients: [{ credential: SENTINEL }],
      }),
    ]),
    0
  );
  assert.deepEqual(received, {
    name: "service-key",
    recipients: [{ credential: SENTINEL }],
    settings: { token: SENTINEL },
    value: SENTINEL,
  });
  assert.ok(
    output
      .printed()
      .includes(
        "$ iii call secrets::set {name, value, settings.token, recipients[].credential}"
      )
  );
  assert.equal(output.printed().includes(SENTINEL), false);
});

test("a secrets::get result is redacted, including its values in errors", async () => {
  const output = harness({
    call: async () =>
      await Promise.resolve({
        name: "service-key",
        value: SENTINEL,
        material: { access_token: SENTINEL },
      }),
  });

  assert.equal(await output.result(["secrets::get", "{}"]), 0);
  assert.ok(
    output
      .printed()
      .includes("result keys: {name, value, material.access_token}")
  );
  assert.equal(output.printed().includes(SENTINEL), false);

  const failed = harness({
    call: async () => await Promise.reject(new Error(SENTINEL)),
  });
  assert.equal(await failed.result(["secrets::get", "{}"]), 1);
  assert.equal(failed.printed().includes(SENTINEL), false);
});

test("keeps the legacy failure display", async () => {
  const output = harness({
    call: async () =>
      await Promise.reject(
        new Error(
          '{"iii-effect":1,"origin":"books::lookup","failure":{"_tag":"NotFound","next":"search"}}'
        )
      ),
  });

  assert.equal(await output.result(["books::lookup", "{}"]), 1);
  assert.ok(
    output
      .stderr()
      .includes('books::lookup failed with NotFound {"next":"search"}')
  );
});

test("redacted failure text includes its code and safe fields, never withheld values", async () => {
  const sentinel = "SENTINEL-PRIVATE-9483";
  class PrivateFailure extends Schema.TaggedError<PrivateFailure>()(
    "PrivateFailure",
    {
      invalid_id: publicInRedactedFailure(Schema.String),
      message: Schema.String,
    }
  ) {}
  const spec = defineFunction({
    description: "Fails with private words and a rejected identifier.",
    error: PrivateFailure,
    id: "cli::private-failure",
    input: Schema.Struct({}),
    output: Schema.Void,
  });
  const error = wireError(
    spec,
    Cause.fail(new PrivateFailure({ invalid_id: sentinel, message: sentinel })),
    { format: "redacted" }
  );
  const output = harness({
    call: async () => await Promise.reject(error),
  });

  assert.equal(await output.result([spec.id, "{}"]), 1);
  assert.match(
    output.stderr(),
    /cli::private-failure failed \(PrivateFailure\) with PrivateFailure/u
  );
  assert.equal(output.printed().includes(sentinel), false);
  assert.equal(output.printed().includes("reference"), false);
});

test("a result from a workspace contract marked returnsCredential is redacted", async () => {
  const output = harness({
    call: async () => await Promise.resolve({ codes: [SENTINEL] }),
  });

  assert.equal(
    await output.result([
      "google-admin::verification-codes::list",
      '{"account":"admin","user":"ada"}',
    ]),
    0
  );
  assert.ok(output.printed().includes("result keys: {codes[]}"));
  assert.equal(output.printed().includes(SENTINEL), false);
});

test("a function whose service declares api.secret_answers has its result redacted", async () => {
  const output = harness({
    call: async () => await Promise.resolve({ answer: SENTINEL }),
  });

  assert.equal(await output.result(["audible::library::get", "{}"]), 0);
  assert.ok(output.printed().includes("result keys: {answer}"));
  assert.equal(output.printed().includes(SENTINEL), false);
});

test("a sign-in step payload and a connect step result are redacted", async () => {
  const signIn = harness({
    call: async () => await Promise.resolve({ accepted: true }),
  });
  assert.equal(
    await signIn.result([
      "google-calendar::sign-in::step",
      JSON.stringify({ answers: { code: SENTINEL } }),
    ]),
    0
  );
  assert.equal(signIn.printed().includes(SENTINEL), false);

  const connectStep = harness({
    call: async () =>
      await Promise.resolve({ answer: { access_token: SENTINEL } }),
  });
  assert.equal(await connectStep.result(["connect::steps::answer", "{}"]), 0);
  assert.equal(connectStep.printed().includes(SENTINEL), false);
});

test("--show-payload refuses on non-TTY stdout without calling or printing the payload", async () => {
  let called = false;
  const output = harness({
    call: async () => {
      called = true;
      return await Promise.resolve({ ok: true });
    },
  });

  assert.equal(
    await output.result([
      "secrets::set",
      JSON.stringify({ value: SENTINEL }),
      "--show-payload",
    ]),
    2
  );
  assert.equal(called, false);
  assert.ok(
    output.printed().includes("--show-payload requires stdout to be a terminal")
  );
  assert.equal(output.printed().includes(SENTINEL), false);
});

test("pnpm call does not echo a payload in its script banner", () => {
  assert.equal(pnpmCallStatus, 2);
  assert.ok(
    pnpmCallOutput.includes("--show-payload requires stdout to be a terminal")
  );
  assert.equal(pnpmCallOutput.includes(SENTINEL), false);
});

test("--show-payload shows the full payload on TTY stdout and keeps the trace line", async () => {
  const output = harness({
    call: async () => await Promise.resolve({ accepted: true }),
    stdoutIsTTY: true,
  });

  assert.equal(
    await output.result([
      "secrets::set",
      JSON.stringify({ value: SENTINEL }),
      "--show-payload",
    ]),
    0
  );
  assert.ok(output.printed().includes(SENTINEL));
  assert.ok(output.stdout().includes(SENTINEL));
  assert.equal(output.stderr().includes(SENTINEL), false);
  assert.ok(output.printed().includes(`trace ${TRACE_ID}`));

  const result = harness({
    call: async () => await Promise.resolve({ value: SENTINEL }),
    stdoutIsTTY: true,
  });
  assert.equal(
    await result.result(["secrets::get", "{}", "--show-payload"]),
    0
  );
  assert.ok(result.printed().includes(SENTINEL));

  const failed = harness({
    call: async () => await Promise.reject(new Error(SENTINEL)),
    stdoutIsTTY: true,
  });
  assert.equal(
    await failed.result(["secrets::get", "{}", "--show-payload"]),
    1
  );
  assert.equal(failed.printed().includes(SENTINEL), false);
});

test("a non-secret function still prints its full result", async () => {
  const output = harness({
    call: async () => await Promise.resolve({ greeting: "Hello Ada" }),
  });

  assert.equal(await output.result(["greeter::greet", '{"name":"Ada"}']), 0);
  assert.ok(output.printed().includes('"greeting": "Hello Ada"'));
  assert.ok(output.printed().includes(`trace ${TRACE_ID}`));
});
