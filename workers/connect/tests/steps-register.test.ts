// Registering a service whose worker signs it in step by step (`auth.type: "worker_steps"`): the
// description holds its id, its name and that auth and nothing connect could hold, only a worker
// named for the id registers it, and an id is one kind of sign-in or the other. Then the rest of
// what the page and the worker do with its accounts: removing one, and the worker's report.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Effect, Exit, Schema } from "effect";
import { call, CurrentInvocation, functionMatches, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import {
  registerService,
  reportAccount,
  stepsCancel,
  stepsCheck,
  stepsForget,
  stepsList,
  stepsStep,
} from "../src/contracts.ts";
import { registerServiceLive } from "../src/services.ts";
import { stepsListLive } from "../src/steps-manage.ts";
import {
  accountKey,
  stepAccounts,
  stepServices,
} from "../src/steps-records.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";
import { IDENTITY, OWN_WORDS, SERVICE, WORKER } from "./steps-stand-in.ts";
import { accountsNow, PAGE, stepsWorld, undated } from "./steps-world.ts";

const provider = await startProvider();

/**
 * Registers what was `sent` (as JSON) as the worker `caller`, as the engine hands it to connect:
 * exactly what was sent, decoded by the contract, the raw payload beside it.
 */
const register = async (sent: string, caller = WORKER) => {
  const world = makeWorld();
  const { close, run } = open(world);
  onTestFinished(close);
  const payload: unknown = JSON.parse(sent);
  const exit = await run(
    Schema.decodeUnknownEffect(registerService.input)(payload).pipe(
      Effect.flatMap((given) => registerServiceLive.handler(given)),
      Effect.provideService(CurrentInvocation, {
        caller: { function: undefined, invocation: undefined, worker: caller },
        functionId: registerService.id,
        invocationId: "test",
        payload,
        recognised: Effect.succeed("recognised" as const),
        within: undefined,
      })
    )
  );
  const kept = world.records("connect.step-services");
  return { exit, kept };
};

const STEPS = {
  auth: { kept: "on_machine", type: "worker_steps" },
  id: SERVICE,
  name: "Chat",
} satisfies typeof registerService.input.Type;

/** The worker's report on the account `main`, with words of its own connect must not repeat. */
const report = (
  ok: boolean,
  kind: "permission_missing" | "sign_in_again" = "sign_in_again"
) =>
  call(reportAccount, {
    account: "main",
    kind,
    ok,
    reason: `${OWN_WORDS} logged out`,
    service: SERVICE,
  });

const DefaultDeny = Schema.Array(Schema.Struct({ glob: Schema.String }));

test("a worker registers a service it signs in itself with its id, its name and its auth alone", async () => {
  // The engine adds who called beside what the worker sent.
  const { exit, kept } = await register(
    JSON.stringify({ ...STEPS, _caller_worker_id: "w-1" })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.service, SERVICE);
  // Connect keeps who registered it, whose steps it calls, and nothing else.
  assert.deepEqual(kept, [
    {
      accounts: "several",
      id: SERVICE,
      kept: "on_machine",
      name: "Chat",
      worker: WORKER,
    },
  ]);
});

test("a worker says whether its network keeps one account or several, and nothing else there", async () => {
  const one = await register(
    JSON.stringify({ ...STEPS, auth: { ...STEPS.auth, accounts: "one" } })
  );
  assert.ok(Exit.isSuccess(one.exit), String(one.exit));
  assert.deepEqual(one.kept, [
    {
      accounts: "one",
      id: SERVICE,
      kept: "on_machine",
      name: "Chat",
      worker: WORKER,
    },
  ]);
  const other = await register(
    JSON.stringify({ ...STEPS, auth: { ...STEPS.auth, accounts: "many" } })
  );
  assert.ok(Exit.isFailure(other.exit));
  assert.deepEqual(other.kept, []);
});

test("a worker_steps description holding anything connect could hold or send is refused, not trimmed", async () => {
  const cases = [
    ["an API", { ...STEPS, api: { base_url: "https://chat.example.com" } }],
    ["a redirect", { ...STEPS, redirect_uri: "https://elsewhere.example.com" }],
    [
      "a secret in auth",
      { ...STEPS, auth: { ...STEPS.auth, secret: "s3cr3t" } },
    ],
    [
      "a redirect in auth",
      {
        ...STEPS,
        auth: { ...STEPS.auth, redirect_uri: "https://x.example.com" },
      },
    ],
    ["an identity", { ...STEPS, identity: { id: "id", path: "/me" } }],
    ["a suite", { ...STEPS, suite: { id: "chat", name: "Chat" } }],
    [
      "a delivery",
      { ...STEPS, deliver: { secret: "CHAT_TOKEN", worker: "chat" } },
    ],
    [
      "a site",
      { ...STEPS, site: { example: "a", kind: "label", name: "Site" } },
    ],
  ] as const;
  const outcomes = await Promise.all(
    cases.map(async ([what, description]) => ({
      what,
      ...(await register(JSON.stringify(description))),
    }))
  );
  for (const { exit, kept, what } of outcomes) {
    assert.ok(Exit.isFailure(exit), what);
    assert.match(String(exit.cause), /ServiceRejected/u, what);
    assert.deepEqual(kept, [], what);
  }
});

test("only a worker named for the id registers it, and kept is only ever on the machine", async () => {
  const other = await register(JSON.stringify({ ...STEPS, id: "chat" }));
  assert.ok(Exit.isFailure(other.exit));
  assert.match(
    String(other.exit.cause),
    /may be signed in by its own steps only/u
  );
  assert.deepEqual(other.kept, []);
  const elsewhere = await register(
    JSON.stringify({
      ...STEPS,
      auth: { kept: "in_connect", type: "worker_steps" },
    })
  );
  assert.ok(Exit.isFailure(elsewhere.exit));
  assert.deepEqual(elsewhere.kept, []);
});

test("every other sign-in still names its API", async () => {
  const { exit } = await register(
    JSON.stringify({
      auth: { in: "header", name: "x-api-key", type: "api_key" },
      id: `${WORKER}-keyed`,
      name: "Keyed",
    })
  );
  assert.ok(Exit.isFailure(exit));
  // Refused as it decodes: only a worker_steps description goes without one.
  assert.match(String(exit.cause), /\["api"\]/u);
});

test("an id is one kind of sign-in: a service connect signs in and a worker's steps never take each other's id", async () => {
  const world = makeWorld({ caller: { worker: WORKER } });
  const { close, run } = open(world);
  onTestFinished(close);
  const keyed = { ...provider.service, id: SERVICE };
  const taken = await run(
    services
      .set(SERVICE, keyed)
      .pipe(
        Effect.andThen(call(registerService, STEPS)),
        Effect.provide(serve(registerServiceLive))
      )
  );
  assert.ok(Exit.isFailure(taken));
  assert.match(
    String(taken.cause),
    /already registered with a sign-in connect keeps/u
  );
  const world2 = makeWorld({ caller: { worker: WORKER } });
  const second = open(world2);
  onTestFinished(second.close);
  const held = await second.run(
    stepServices
      .set(SERVICE, {
        id: SERVICE,
        kept: "on_machine",
        name: "Chat",
        worker: WORKER,
      })
      .pipe(
        Effect.andThen(call(registerService, keyed)),
        Effect.provide(serve(registerServiceLive))
      )
  );
  assert.ok(Exit.isFailure(held));
  assert.match(String(held.cause), /signed in by its own worker's steps/u);
});

test("removing an account waits for its worker to sign it out, running or not; removing again is a no-op", async () => {
  const steps = stepsWorld();
  onTestFinished(steps.close);
  steps.worker.confirmed = true;
  const done = await steps.run(
    call(stepsStep, { page: PAGE, service: SERVICE })
  );
  assert.ok(Exit.isSuccess(done) && "done" in done.value);
  const forget = async () =>
    await steps.run(call(stepsForget, { account: "main", service: SERVICE }));
  steps.worker.down = true;
  const notTold = await forget();
  assert.ok(Exit.isSuccess(notTold));
  assert.equal(notTold.value.removed, false);
  assert.equal(
    notTold.value.why,
    "Chat did not answer the sign-out, so it may still be signed in on this machine. Try again."
  );
  assert.deepEqual(await accountsNow(steps), ["main"]);
  steps.worker.down = false;
  const told = await forget();
  assert.ok(Exit.isSuccess(told) && told.value.removed);
  assert.deepEqual(steps.worker.forgotten, [`${SERVICE}/main`]);
  assert.deepEqual(await accountsNow(steps), []);
  const again = await forget();
  assert.ok(Exit.isSuccess(again) && again.value.removed);
  // Gone already, it is gone whether or not its worker answers.
  steps.worker.down = true;
  const goneAndDown = await forget();
  assert.ok(Exit.isSuccess(goneAndDown) && goneAndDown.value.removed);
  steps.worker.down = false;
  // Its worker not running: the account stays until it signs it out, since its login may be on.
  const redo = await steps.run(
    call(stepsStep, { page: PAGE, service: SERVICE })
  );
  assert.ok(Exit.isSuccess(redo) && "done" in redo.value);
  steps.worker.running = false;
  const notRunning = await forget();
  assert.ok(Exit.isSuccess(notRunning) && !notRunning.value.removed);
  assert.equal(
    notRunning.value.why,
    "Chat is not running here, so the sign-out did not get an answer and it may still be signed in on this machine. Try again once it runs."
  );
  assert.deepEqual(await accountsNow(steps), ["main"]);
  steps.worker.running = true;
  const back = await forget();
  assert.ok(Exit.isSuccess(back) && back.value.removed);
  assert.deepEqual(await accountsNow(steps), []);
  assert.equal(steps.everything().includes(OWN_WORDS), false);
});

test("only the service's own worker reports whether an account still works, said in connect's words", async () => {
  const seeded = stepAccounts.set(accountKey(SERVICE, "main"), {
    account: "main",
    connected_at: "2026-12-01T09:00:00.000Z",
    identity: IDENTITY,
    service: SERVICE,
    status: "connected",
  });
  const stranger = stepsWorld({ caller: "another-worker" });
  onTestFinished(stranger.close);
  const refused = await stranger.run(
    seeded.pipe(Effect.andThen(report(false)))
  );
  assert.ok(Exit.isFailure(refused));
  assert.match(String(refused.cause), /NotOwner/u);
  const steps = stepsWorld({ caller: WORKER });
  onTestFinished(steps.close);
  const out = await steps.run(seeded.pipe(Effect.andThen(report(false))));
  assert.ok(Exit.isSuccess(out), String(out));
  assert.equal(out.value.status, "needs_sign_in");
  assert.equal(out.value.display_name, IDENTITY.name);
  const row = await steps.run(stepsListLive.handler({}));
  assert.ok(Exit.isSuccess(row));
  assert.deepEqual(undated(row.value.services[0]?.accounts), [
    {
      account: "main",
      display_name: IDENTITY.name,
      name: IDENTITY.name,
      reason: "Chat signed this account out. Sign in again.",
      reason_key: "steps.report.sign-in-again",
      status: "needs_sign_in",
    },
  ]);
  const back = await steps.run(report(true));
  assert.ok(Exit.isSuccess(back) && back.value.status === "connected");
  assert.equal(back.value.reason, undefined);
  assert.equal(steps.everything().includes(OWN_WORDS), false);
});

test("a repeated report is told once; one for another reason is a change", async () => {
  const steps = stepsWorld({ caller: WORKER });
  onTestFinished(steps.close);
  const seeded = stepAccounts.set(accountKey(SERVICE, "main"), {
    account: "main",
    connected_at: "2026-12-01T09:00:00.000Z",
    identity: IDENTITY,
    service: SERVICE,
    status: "connected",
  });
  const told = async (reporting: ReturnType<typeof report>) => {
    const before = steps.world.events.length;
    const exit = await steps.run(reporting);
    assert.ok(Exit.isSuccess(exit), String(exit));
    return steps.world.events.length - before;
  };
  await steps.run(seeded);
  assert.equal(await told(report(false)), 1);
  assert.equal(await told(report(false)), 0);
  assert.equal(await told(report(false, "permission_missing")), 1);
  assert.equal(await told(report(false, "permission_missing")), 0);
  assert.equal(await told(report(true)), 1);
  assert.equal(await told(report(true)), 0);
});

test("every function that starts, moves on, stops or reads a step is denied to agents, here and in agent-guard", () => {
  const ids = [stepsStep, stepsCancel, stepsCheck, stepsForget, stepsList].map(
    (spec) => spec.id
  );
  const rules = readFileSync(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  )
    .split("\n")
    .flatMap((line) => {
      const rule = /^\s*-\s*"?(?<rule>[^"#]+?)"?\s*$/u.exec(line)?.groups?.rule;
      return rule === undefined ? [] : [rule];
    });
  const denied = Schema.decodeUnknownSync(DefaultDeny)(
    JSON.parse(
      readFileSync(
        new URL("../../agent-guard/src/default-deny.json", import.meta.url),
        "utf-8"
      )
    )
  );
  for (const id of ids) {
    const first = rules.find((rule) =>
      functionMatches([rule.replace(/^!/u, "")], id)
    );
    assert.ok(
      first?.startsWith("!") === true,
      `${id} is denied before anything allows it`
    );
    assert.ok(
      functionMatches(
        denied.map(({ glob }) => glob),
        id
      ),
      `${id} is in agent-guard's DEFAULT_DENY`
    );
  }
  for (const spec of [
    stepsStep,
    stepsCancel,
    stepsCheck,
    stepsForget,
    stepsList,
  ]) {
    assert.equal(spec.callers, "app", spec.id);
  }
});
