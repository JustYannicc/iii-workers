// A request refused because an input it carries is not given: the account keeps what was asked for,
// by the path its service declared, so the Connections page can ask the person then and not before;
// and it goes once the person gives it or says not now.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option, Schema } from "effect";
import { call, implement, serve } from "iii-effect";
import { test } from "vitest";

import {
  AccountRecord,
  keepingInputs,
  publicAccount,
  services,
  storedAccount,
} from "../src/accounts.ts";
import { inputChanged, request } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { removeInputLive, setInputLive } from "../src/input-functions.ts";
import { fillInputs, inputSecret } from "../src/inputs.ts";
import { listServicesLive } from "../src/services.ts";
import { OldAccountRecord, OldService } from "./fixtures/stored-333cef97.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

/** The stand-in service: a certificate and its password, both for one upload, and one it needs. */
const tasks: OAuthService = {
  ...provider.service,
  api: {
    ...provider.service.api,
    inputs: [
      {
        fills: [
          {
            doing: "add a certificate",
            path: "/api/body",
            pointers: ["/certificate"],
          },
        ],
        kind: "text",
        label: "Your certificate",
        name: "certificate",
        purpose: "Only for signed mail.",
      },
      {
        fills: [{ path: "/api/body", pointers: ["/password"] }],
        kind: "text",
        label: "Its password",
        name: "password",
      },
      {
        fills: [{ path: "/api/reflect", pointers: ["/pin"] }],
        kind: "text",
        label: "Your PIN",
        name: "pin",
        needed: "always",
      },
    ],
  },
};

const CERTIFICATE = { $input: "certificate" };
const PASSWORD = { $input: "password" };

const world = () => {
  const told: (typeof inputChanged.input.Type)[] = [];
  const made = makeWorld({});
  const live = serve(
    requestLive,
    implement(inputChanged, (event) =>
      Effect.sync(() => {
        told.push(event);
        return {};
      })
    )
  ).pipe(Layer.provideMerge(made.layer));
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof live>>
  ) => {
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* ready() {
        yield* services.set(tasks.id, tasks);
        yield* connect(provider, "main", tasks);
        return yield* effect;
      }).pipe(Effect.provide(live))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  return { made, run, told };
};

const send = (body: typeof request.input.Type.body) =>
  call(request, {
    body,
    method: "POST",
    path: "/api/body",
    service: "tasks",
  }).pipe(Effect.flip);

const record = storedAccount({ account: "main", service: "tasks" }).pipe(
  Effect.map(Option.getOrThrow)
);

/** What the page is told the account was asked for. */
const asked = record.pipe(
  Effect.flatMap(publicAccount),
  Effect.map((account) => account.inputs_asked)
);

const give = (input: string, text: string) =>
  setInputLive.handler({ account: "main", input, service: "tasks", text });

test("nothing is asked of a connected account until a request is refused for want of an input, then all it lacks, once", async () => {
  const { run, told } = world();
  const seen = await run(
    Effect.gen(function* refusedTwice() {
      const before = yield* asked;
      const refusal = yield* send({
        certificate: CERTIFICATE,
        password: PASSWORD,
      });
      const after = yield* asked;
      yield* send({ certificate: CERTIFICATE, password: PASSWORD });
      return { after, before, refusal };
    })
  );
  assert.equal(seen.before, undefined);
  assert.equal(seen.refusal._tag, "RequestRefused");
  assert.match(seen.refusal.message, /Connections page/u);
  assert.deepEqual(seen.after, [
    { doing: "add a certificate", input: "tasks:certificate" },
    { input: "tasks:password" },
  ]);
  // Refused again for the same: said once.
  assert.deepEqual(
    told.map(({ input, status }) => [input, status]),
    [
      ["certificate", "asked"],
      ["password", "asked"],
    ]
  );
});

test("a marker the caller put where no input goes asks the person for nothing", async () => {
  const { run, told } = world();
  const seen = await run(
    send({ note: CERTIFICATE }).pipe(Effect.andThen(asked))
  );
  assert.equal(seen, undefined);
  assert.deepEqual(told, []);
});

test("an input given is asked for no longer, and the request then carries it", async () => {
  const { run, told } = world();
  const seen = await run(
    Effect.gen(function* given() {
      yield* send({ certificate: CERTIFICATE });
      yield* give("certificate", "the-certificate-0123456789");
      const left = yield* asked;
      const answer = yield* call(request, {
        body: { certificate: CERTIFICATE },
        method: "POST",
        path: "/api/body",
        service: "tasks",
      });
      return { answer, left };
    })
  );
  assert.equal(seen.left, undefined);
  assert.equal(seen.answer.status, 200);
  assert.deepEqual(
    told.map(({ status }) => status),
    ["asked", "given"]
  );
});

test("an input given while the request was on its way is not asked for", async () => {
  const { run } = world();
  const seen = await run(
    Effect.gen(function* meanwhile() {
      const before = yield* record;
      yield* give("certificate", "the-certificate-0123456789");
      const refusal = yield* fillInputs(tasks, before, {
        body: { certificate: CERTIFICATE },
        path: "/api/body",
      }).pipe(Effect.flip);
      return { left: yield* asked, refusal };
    })
  );
  assert.equal(seen.refusal._tag, "RequestRefused");
  assert.equal(seen.left, undefined);
});

test("not now stops asking and deletes nothing that is given", async () => {
  const { made, run } = world();
  const name = inputSecret("tasks", "main", "certificate");
  const seen = await run(
    Effect.gen(function* notNow() {
      yield* give("certificate", "the-certificate-0123456789");
      made.readersOf.set(name, ["someone-else"]);
      yield* send({ certificate: CERTIFICATE });
      const whileShared = yield* asked;
      yield* removeInputLive.handler({
        account: "main",
        asked_only: true,
        input: "certificate",
        service: "tasks",
      });
      return { left: yield* record, whileShared };
    })
  );
  // Given, but no longer connect's alone: the person is asked for it again.
  assert.deepEqual(seen.whileShared, [
    { doing: "add a certificate", input: "tasks:certificate" },
  ]);
  assert.equal(seen.left.inputs_asked, undefined);
  assert.deepEqual(seen.left.inputs, ["tasks:certificate"]);
  assert.ok(made.secrets.has(name), "what was given is still kept");
});

test("a secret store that does not answer is no reason to ask the person again", async () => {
  const { made, run } = world();
  const seen = await run(
    Effect.gen(function* silent() {
      yield* give("certificate", "the-certificate-0123456789");
      made.refuseReads.add(inputSecret("tasks", "main", "certificate"));
      const refusal = yield* send({ certificate: CERTIFICATE });
      return { left: yield* asked, refusal };
    })
  );
  assert.equal(seen.refusal._tag, "RequestRefused");
  assert.equal(seen.left, undefined);
});

test("signing the account in again keeps what was given and what was asked for", async () => {
  const { run } = world();
  const seen = await run(
    Effect.gen(function* signedInAgain() {
      yield* give("password", "the-password-0123456789");
      yield* send({ certificate: CERTIFICATE });
      yield* connect(provider, "main", tasks);
      return yield* record;
    })
  );
  assert.deepEqual(seen.inputs, ["tasks:password"]);
  assert.deepEqual(seen.inputs_asked, [
    { input: "tasks:certificate", path: "/api/body" },
  ]);
});

test("the list says which input is needed always and what each is for, and no path", async () => {
  const { run } = world();
  const { services: listed } = await run(listServicesLive.handler({}));
  assert.deepEqual(listed.find(({ id }) => id === "tasks")?.inputs, [
    {
      kind: "text",
      label: "Your certificate",
      name: "certificate",
      purpose: "Only for signed mail.",
    },
    { kind: "text", label: "Its password", name: "password" },
    { kind: "text", label: "Your PIN", name: "pin", needed: "always" },
  ]);
});

test("an earlier connect reads an account that was asked and a service that says what its inputs are for", () => {
  const base: AccountRecord = {
    account: "main",
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "u-1", name: "ada@example.com" },
    scopes: [],
    service: "tasks",
    status: "connected",
  };
  const stored = Schema.encodeSync(AccountRecord)(
    keepingInputs(base, {
      inputs: ["tasks:password"],
      inputs_asked: [{ input: "tasks:certificate", path: "/api/body" }],
    })
  );
  const old = Schema.decodeUnknownOption(OldAccountRecord)(stored);
  assert.ok(Option.isSome(old), "the older connect drops the account");
  assert.deepEqual(old.value.inputs, ["tasks:password"]);
  const service: Service = tasks;
  const oldService = Schema.decodeUnknownOption(OldService)(service);
  assert.ok(Option.isSome(oldService), "the older connect drops the service");
  assert.equal(oldService.value.api.inputs?.length, 3);
});
