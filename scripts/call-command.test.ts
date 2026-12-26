import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { Cause } from "effect";
import type * as Schema from "effect/Schema";
import { afterAll, beforeAll, test, vi } from "vitest";

import { jsonFormat } from "../packages/iii-effect/src/json-format.ts";
import { wireError } from "../packages/iii-effect/src/wire.ts";
import { BlankName } from "../workers/greeter/src/contracts.ts";
import {
  hasSecretAnswerInput,
  nodePayloadFileSystem,
  runCall,
  withManagerToken,
} from "./call-command.ts";
import type { PayloadFileSystem } from "./call-command.ts";
import { namedContracts } from "./worker-contracts.ts";

const SENTINEL = "sentinel-7f3a-secret-value";
const TRACE_ID = "0123456789abcdef0123456789abcdef";
const payloadDirectory = mkdtempSync(
  path.join(os.tmpdir(), "iii-call-payload-")
);

type Call = (
  functionId: string,
  payload: Schema.Json
) => Promise<Schema.Json | undefined>;

let pnpmCallStatus: number | null | undefined;
let pnpmCallOutput = "";

beforeAll(() => {
  const result = spawnSync(
    "pnpm",
    ["call", "secrets::set", JSON.stringify({ value: SENTINEL })],
    {
      cwd: path.resolve(import.meta.dirname, ".."),
      encoding: "utf-8",
    }
  );
  pnpmCallStatus = result.status;
  pnpmCallOutput = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
});

afterAll(() => {
  rmSync(payloadDirectory, { force: true, recursive: true });
});

const payloadFile = (name: string, contents: string, mode = 0o600): string => {
  const file = path.join(payloadDirectory, name);
  writeFileSync(file, contents, { mode: 0o600 });
  chmodSync(file, mode);
  return file;
};

const harness = (
  options: {
    readonly call?: Call;
    readonly payloadFileSystem?: PayloadFileSystem;
    readonly stdoutIsTTY?: boolean;
  } = {}
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const printed = () => [...stdout, ...stderr].join("\n");
  const baseRuntime = {
    call: options.call ?? (async () => await Promise.resolve({ ok: true })),
    runWithSpan: async (
      _name: string,
      run: (traceId: string) => Promise<number>
    ) => await run(TRACE_ID),
    stdoutIsTTY: options.stdoutIsTTY ?? false,
    writeStderr: (line: string) => {
      stderr.push(line);
    },
    writeStdout: (line: string) => {
      stdout.push(line);
    },
  };
  const runtime =
    options.payloadFileSystem === undefined
      ? baseRuntime
      : { ...baseRuntime, payloadFileSystem: options.payloadFileSystem };
  const result = async (args: readonly string[]) =>
    await runCall(args, runtime);
  return {
    printed,
    result,
    stderr: () => stderr.join("\n"),
    stdout: () => stdout.join("\n"),
  };
};

test("a 0600 payload file is accepted and prints key paths without values", async () => {
  let received: Schema.Json | undefined;
  const output = harness({
    call: async (_functionId, payload) => {
      received = payload;
      return await Promise.resolve({ saved: true });
    },
    stdoutIsTTY: true,
  });

  assert.equal(
    await output.result([
      "secrets::set",
      "--payload-file",
      payloadFile(
        "secret.json",
        JSON.stringify({
          name: "service-key",
          value: SENTINEL,
          settings: { token: SENTINEL },
          recipients: [{ credential: SENTINEL }],
        })
      ),
      "--show-payload",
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

test("payload files with mode 0644 are refused without echoing contents", async () => {
  const output = harness();

  assert.equal(
    await output.result([
      "greeter::greet",
      "--payload-file",
      payloadFile(
        "public-mode.json",
        JSON.stringify({ name: SENTINEL }),
        0o644
      ),
    ]),
    2
  );
  assert.match(output.printed(), /mode is not 0600/u);
  assert.equal(output.printed().includes(SENTINEL), false);
});

test("payload files owned by another uid are refused without echoing contents", async () => {
  const files: PayloadFileSystem = {
    ...nodePayloadFileSystem,
    fstat: (fd) => {
      const stat = nodePayloadFileSystem.fstat(fd);
      return {
        dev: stat.dev,
        ino: stat.ino,
        isFile: () => stat.isFile(),
        mode: stat.mode,
        uid: stat.uid + 1,
      };
    },
  };
  const output = harness({ payloadFileSystem: files });

  assert.equal(
    await output.result([
      "greeter::greet",
      "--payload-file",
      payloadFile("other-owner.json", JSON.stringify({ name: SENTINEL })),
    ]),
    2
  );
  assert.match(output.printed(), /not yours/u);
  assert.equal(output.printed().includes(SENTINEL), false);
});

test("payload file symlinks and directories are refused without echoing contents", async () => {
  const target = payloadFile("target.json", JSON.stringify({ name: SENTINEL }));
  const link = path.join(payloadDirectory, "link.json");
  const directory = path.join(payloadDirectory, "directory");
  symlinkSync(target, link);
  mkdirSync(directory);

  await Promise.all(
    [link, directory].map(async (file) => {
      const output = harness();
      assert.equal(
        await output.result(["greeter::greet", "--payload-file", file]),
        2
      );
      assert.match(output.printed(), /not a regular file/u);
      assert.equal(output.printed().includes(SENTINEL), false);
    })
  );
});

test("invalid payload-file JSON is refused without echoing contents", async () => {
  const output = harness();
  const file = payloadFile("invalid.json", `{ "secret": "${SENTINEL}"`);

  assert.equal(
    await output.result(["greeter::greet", "--payload-file", file]),
    2
  );
  assert.match(output.printed(), /payload file is not valid JSON/u);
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
          '{"iii-effect":1,"origin":"greeter::greet","failure":{"_tag":"NotFound","next":"search"}}'
        )
      ),
  });

  assert.equal(await output.result(["greeter::greet", "{}"]), 1);
  assert.ok(
    output
      .stderr()
      .includes('greeter::greet failed with NotFound {"next":"search"}')
  );
});

test("a workspace failure remains readable without withheld values", async () => {
  const sentinel = "SENTINEL-PRIVATE-9483";
  const contracts = await namedContracts(
    path.resolve(import.meta.dirname, "../workers/greeter")
  );
  const greet = contracts.find(({ spec }) => spec.id === "greeter::greet");
  assert.ok(greet);
  const error = wireError(
    greet.spec,
    Cause.fail(new BlankName({ given: sentinel })),
    { format: "redacted" }
  );
  const output = harness({
    call: async () => await Promise.reject(error),
  });

  assert.equal(await output.result([greet.spec.id, "{}"]), 1);
  assert.match(
    output.stderr(),
    /greeter::greet failed \(BlankName\) with BlankName/u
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

test("a workspace contract's writeOnly input is recognized as a secret answer", async () => {
  const contracts = await namedContracts(
    path.resolve(import.meta.dirname, "../workers/connect")
  );
  const step = contracts.find(({ spec }) => spec.id === "connect::steps::step");

  assert.ok(step);
  assert.equal(
    hasSecretAnswerInput(step.spec),
    true,
    JSON.stringify(jsonFormat(step.spec.input))
  );
});

test("a function whose service declares api.secret_answers has its result redacted", async () => {
  const output = harness({
    call: async () => await Promise.resolve({ answer: SENTINEL }),
  });

  assert.equal(await output.result(["audible::library::get", "{}"]), 0);
  assert.ok(output.printed().includes("result keys: {answer}"));
  assert.equal(output.printed().includes(SENTINEL), false);
});

test("protected input functions refuse non-empty inline payloads", async () => {
  await Promise.all(
    [
      "secrets::set",
      "google-calendar::sign-in::step",
      "connect::steps::step",
    ].map(async (functionId) => {
      let called = false;
      const output = harness({
        call: async () => {
          called = true;
          return await Promise.resolve({ ok: true });
        },
      });

      assert.equal(
        await output.result([functionId, JSON.stringify({ answer: SENTINEL })]),
        2
      );
      assert.match(output.printed(), /pass --payload-file/u);
      assert.equal(output.printed().includes(SENTINEL), false);
      assert.equal(called, false);
    })
  );
});

test("protected inputs may be passed from a payload file", async () => {
  await Promise.all(
    [
      "secrets::set",
      "google-calendar::sign-in::step",
      "connect::steps::step",
    ].map(async (functionId, index) => {
      const output = harness();
      assert.equal(
        await output.result([
          functionId,
          "--payload-file",
          payloadFile(
            `protected-${index}.json`,
            JSON.stringify({ answer: SENTINEL })
          ),
        ]),
        0
      );
      assert.equal(output.printed().includes(SENTINEL), false);
      assert.match(output.printed(), /result keys: \{ok\}/u);
    })
  );
});

test("unresolvable configuration and state results print only key paths", async () => {
  await Promise.all(
    ["configuration::get", "state::get"].map(async (functionId) => {
      const output = harness({
        call: async () =>
          await Promise.resolve({
            value: SENTINEL,
            nested: { token: SENTINEL },
          }),
      });

      assert.equal(await output.result([functionId, "{}"]), 0);
      assert.ok(
        output.printed().includes("result keys: {value, nested.token}")
      );
      assert.equal(output.printed().includes(SENTINEL), false);
    })
  );
});

test("empty inline payloads remain allowed for protected input functions", async () => {
  const none = harness();
  assert.equal(await none.result(["secrets::set"]), 0);

  const empty = harness();
  assert.equal(await empty.result(["secrets::set", "{}"]), 0);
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
  assert.ok(pnpmCallOutput.includes("pass --payload-file"));
  assert.equal(pnpmCallOutput.includes(SENTINEL), false);
});

test("--show-payload shows an unprotected inline payload on TTY stdout", async () => {
  const output = harness({
    call: async () => await Promise.resolve({ accepted: true }),
    stdoutIsTTY: true,
  });

  assert.equal(
    await output.result([
      "greeter::greet",
      JSON.stringify({ name: SENTINEL }),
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
  assert.ok(result.printed().includes("result keys: {value}"));
  assert.equal(result.printed().includes(SENTINEL), false);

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

test("the engine reads the proof steps use still print their full results", async () => {
  await Promise.all(
    ["engine::logs::list", "engine::functions::list"].map(
      async (functionId) => {
        const output = harness({
          call: async () => await Promise.resolve({ items: ["visible-entry"] }),
        });

        assert.equal(await output.result([functionId, "{}"]), 0);
        assert.ok(output.printed().includes('"visible-entry"'));
      }
    )
  );
});

test("other engine functions without a workspace contract print only key paths", async () => {
  const output = harness({
    call: async () => await Promise.resolve({ value: SENTINEL }),
  });

  assert.equal(await output.result(["engine::workers::list", "{}"]), 0);
  assert.ok(output.printed().includes("result keys: {value}"));
  assert.equal(output.printed().includes(SENTINEL), false);
});

test("a non-secret function still prints its full result", async () => {
  const output = harness({
    call: async () => await Promise.resolve({ greeting: "Hello Ada" }),
  });

  assert.equal(await output.result(["greeter::greet", '{"name":"Ada"}']), 0);
  assert.ok(output.printed().includes('"greeting": "Hello Ada"'));
  assert.ok(output.printed().includes(`trace ${TRACE_ID}`));
});

const announces = async () =>
  await Promise.resolve({ manager: { token_source: "env" } });
const older = async () => await Promise.resolve({ count: 1 });
const away = async () => await Promise.reject(new Error("away"));

test("a call that changes a secret takes the token its secrets worker announces, and no other call does", async () => {
  const token = "made-up-token-of-more-than-32-characters";
  vi.stubEnv("III_SECRETS_MANAGER_TOKEN", token);
  try {
    const payload = { consumers: ["a"], name: "A" };
    const given = { ...payload, manager_token: "given" };
    assert.deepEqual(
      await Promise.all([
        withManagerToken("secrets::access", payload, announces),
        withManagerToken("secrets::access", payload, older),
        withManagerToken("secrets::access", payload, away),
        withManagerToken("secrets::get", payload, announces),
        withManagerToken("secrets::access", given, announces),
        withManagerToken("secrets::access", ["A"], announces),
      ]),
      [
        { ...payload, manager_token: token },
        payload,
        payload,
        payload,
        given,
        ["A"],
      ]
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
