// The rows of services whose own worker signs them in, as connect's page drives them (ui/src/
// steps-state.ts) over an in-memory console: what a step shows is held only for this page and only
// while it works, the page asks again by itself while something is shown, a step that was not
// answered is never drawn as connected or gone, what a person types is handed over once and kept
// by no atom, and Cancel and Remove do what they say once.
import assert from "node:assert/strict";

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { stepsRename, stepsWorkersChanged } from "../src/contracts.ts";
import type { StepShown } from "../src/contracts.ts";
import {
  answersOnce,
  cancelOf,
  driveOf,
  forgetProblems,
  forgetStepAccount,
  PAGE,
  phases,
  renameProblems,
  renameStepAccount,
  rowsSettle,
  stepRows,
} from "../ui/src/steps-state.ts";
import type { Drive } from "../ui/src/steps-state.ts";
import {
  IDLE,
  stepAccountTitle,
  tidyTitle,
  whyNotStepTitle,
} from "../ui/src/steps.ts";
import type { StepRow } from "../ui/src/steps.ts";

const SERVICE = "chat-bridge-chat";
const QR = "QR-PLANTED-page-41b7";
const SOON = "2099-01-01T00:00:00Z";

const qr: StepShown = {
  account: "main",
  data: QR,
  expires_at: SOON,
  instead: { input: { use: "code" }, label: "Use a code instead" },
  show: "qr",
  sign_in_id: "si-1",
};

const steps = (...answers: (StepShown | Error)[]) => {
  const queue = [...answers];
  return fakeConsole((functionId, payload) => {
    if (functionId === "connect::steps::step") {
      const next = queue.shift();
      if (next === undefined) {
        throw new Error("asked once too often");
      }
      if (next instanceof Error) {
        throw next;
      }
      return next;
    }
    if (functionId === "connect::steps::cancel") {
      return { cancelled: true };
    }
    if (functionId === "connect::steps::forget") {
      return { removed: false, why: "Chat did not answer." };
    }
    if (functionId === "connect::steps::list") {
      return {
        services: [
          {
            accounts: [
              { account: "main", name: "+1 202 555 0100", status: "connected" },
            ],
            accounts_kept: "one",
            id: SERVICE,
            name: "Chat",
            reach: "running",
            worker: "chat-bridge",
          },
        ],
      };
    }
    if (functionId === "connect::steps::rename") {
      const { account } = Schema.decodeUnknownSync(stepsRename.input)(payload);
      return { renamed: account !== "gone" };
    }
    throw new Error(`not connect's: ${functionId}`);
  });
};

const asked = (console: ReturnType<typeof steps>, functionId: string) =>
  console.calls.flatMap((each) =>
    each.functionId === functionId ? [each.payload] : []
  );

/** Sets a row's drive and waits until it needs the person again. */
const drive = async (registry: AtomRegistry.AtomRegistry, given: Drive) => {
  registry.set(driveOf(SERVICE), given);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, driveOf(SERVICE), {
      suspendOnWaiting: true,
    })
  );
};

const phaseIn = (registry: AtomRegistry.AtomRegistry) =>
  registry.get(phases)[SERVICE] ?? IDLE;

test("a QR code is held for this page while it is shown; the page asks again by itself until done", async () => {
  const console = steps(qr, {
    account: "main",
    done: { name: "+41 79 000 00 01" },
  });
  const registry = console.registry();
  registry.mount(phases);
  await drive(registry, { kind: "start" });
  // Done after asking again on its own: nothing of the code is left on the page.
  assert.deepEqual(phaseIn(registry), IDLE);
  assert.deepEqual(asked(console, "connect::steps::step"), [
    { page: PAGE, service: SERVICE },
    { page: PAGE, service: SERVICE, sign_in_id: "si-1" },
  ]);
  assert.equal(JSON.stringify(registry.get(phases)).includes(QR), false);
});

test("a step that was not answered is drawn as away, never as connected or gone; Try again goes on with the same sign-in", async () => {
  const ask: StepShown = {
    account: "main",
    ask: [{ kind: "phone", label: "Phone number", name: "phone" }],
    sign_in_id: "si-1",
  };
  const console = steps(ask, new Error("engine away"), ask);
  const registry = console.registry();
  registry.mount(phases);
  await drive(registry, { kind: "start" });
  assert.equal(phaseIn(registry).kind, "ask");
  await drive(registry, {
    answers: answersOnce({ phone: "+41795550199" }),
    kind: "answer",
  });
  const away = phaseIn(registry);
  assert.ok(away.kind === "away" && away.signInId === "si-1");
  await drive(registry, { kind: "retry" });
  assert.deepEqual(asked(console, "connect::steps::step").at(-1), {
    page: PAGE,
    service: SERVICE,
    sign_in_id: "si-1",
  });
  assert.equal(phaseIn(registry).kind, "ask");
});

test("answers are handed over once: the holder is empty after, and no atom keeps them", async () => {
  const ask: StepShown = {
    account: "main",
    ask: [{ kind: "password", label: "Password", name: "password" }],
    sign_in_id: "si-2",
  };
  const console = steps(ask, { account: "main", done: { name: "me" } });
  const registry = console.registry();
  registry.mount(phases);
  await drive(registry, { kind: "start" });
  const holder = answersOnce({ password: "pw-planted-page-7c" });
  await drive(registry, { answers: holder, kind: "answer" });
  assert.equal(holder.values, undefined);
  assert.deepEqual(asked(console, "connect::steps::step").at(-1), {
    input: { password: "pw-planted-page-7c" },
    page: PAGE,
    service: SERVICE,
    sign_in_id: "si-2",
  });
  assert.equal(
    JSON.stringify(registry.get(phases)).includes("pw-planted"),
    false
  );
});

test("answers are not sent while the console is not connected, and the person is told", async () => {
  const ask: StepShown = {
    account: "main",
    ask: [{ kind: "password", label: "Password", name: "password" }],
    sign_in_id: "si-3",
  };
  const console = steps(ask);
  const registry = console.registry();
  registry.mount(phases);
  await drive(registry, { kind: "start" });
  console.connection("reconnecting");
  const holder = answersOnce({ password: "pw-planted-late" });
  await drive(registry, { answers: holder, kind: "answer" });
  assert.equal(holder.values, undefined);
  assert.equal(asked(console, "connect::steps::step").length, 1);
  assert.equal(phaseIn(registry).kind, "away");
});

test("another page's sign-in is a refusal; Start here instead asks to take it over", async () => {
  const console = steps(
    { elsewhere: { why: "Chat is being signed in on another page." } },
    {
      account: "main",
      code: "AB12",
      expires_at: SOON,
      show: "code",
      sign_in_id: "si-5",
    }
  );
  const registry = console.registry();
  registry.mount(phases);
  await drive(registry, { kind: "start" });
  assert.deepEqual(phaseIn(registry), {
    kind: "elsewhere",
    why: "Chat is being signed in on another page.",
  });
  assert.deepEqual(asked(console, "connect::steps::step"), [
    { page: PAGE, service: SERVICE },
  ]);
  registry.set(driveOf(SERVICE), { kind: "start", replace: true });
  // The code it then shows is asked for again until Cancel: stop it here.
  registry.set(cancelOf(SERVICE), null);
  assert.deepEqual(asked(console, "connect::steps::step")[1], {
    page: PAGE,
    replace: true,
    service: SERVICE,
  });
});

test("Cancel stops the asking, tells connect once, and leaves the row idle; a second Cancel tells nobody", async () => {
  const ask: StepShown = {
    account: "main",
    ask: [{ kind: "phone", label: "Phone number", name: "phone" }],
    sign_in_id: "si-4",
  };
  const console = steps(ask);
  const registry = console.registry();
  registry.mount(phases);
  await drive(registry, { kind: "start" });
  const cancel = async () => {
    registry.set(cancelOf(SERVICE), null);
    await Effect.runPromise(
      AtomRegistry.getResult(registry, cancelOf(SERVICE), {
        suspendOnWaiting: true,
      })
    );
  };
  await cancel();
  await cancel();
  assert.deepEqual(asked(console, "connect::steps::cancel"), [
    { page: PAGE, service: SERVICE, sign_in_id: "si-4" },
  ]);
  assert.deepEqual(phaseIn(registry), IDLE);
});

test("Remove that its worker could not do keeps the account and says why; Try again asks once more, the same way", async () => {
  const console = steps();
  const registry = console.registry();
  registry.mount(forgetProblems);
  registry.mount(stepRows);
  await Effect.runPromise(AtomRegistry.getResult(registry, stepRows));
  const remove = async () => {
    registry.set(forgetStepAccount, { account: "main", service: SERVICE });
    await Effect.runPromise(
      AtomRegistry.getResult(registry, forgetStepAccount, {
        suspendOnWaiting: true,
      })
    );
  };
  await remove();
  assert.deepEqual(registry.get(forgetProblems), {
    [`${SERVICE}/main`]: "Chat did not answer.",
  });
  await remove();
  assert.deepEqual(asked(console, "connect::steps::forget"), [
    { account: "main", service: SERVICE },
    { account: "main", service: SERVICE },
  ]);
});

test("Remove clears why an earlier sign-in of the row stopped: the person acted, and it has nothing true left to say", async () => {
  const console = steps({
    refused: { why: "Chat is already signed in here as another account." },
  });
  const registry = console.registry();
  registry.mount(phases);
  registry.mount(forgetProblems);
  await drive(registry, { kind: "start" });
  assert.equal(registry.get(phases)[SERVICE]?.kind, "stopped");
  registry.set(forgetStepAccount, { account: "main", service: SERVICE });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, forgetStepAccount, {
      suspendOnWaiting: true,
    })
  );
  assert.deepEqual(registry.get(phases)[SERVICE], IDLE);
});

test("a report that changed only the time is read by an open page, and settles nothing", async () => {
  let reads = 0;
  const console = fakeConsole((id) => {
    if (id !== "connect::steps::list") {
      return {};
    }
    reads += 1;
    return {
      services: [
        {
          accounts: [
            {
              account: "main",
              checked_at: `2026-12-23T1${reads}:00:00.000Z`,
              name: "+1 202 555 0100",
              status: "connected",
            },
          ],
          accounts_kept: "one",
          id: SERVICE,
          name: "Chat",
          reach: "running",
          worker: "chat-bridge",
        },
      ],
    };
  });
  const registry = console.registry();
  registry.mount(phases);
  registry.mount(rowsSettle);
  registry.mount(forgetProblems);
  registry.mount(stepRows);
  const read = async () => {
    await Effect.runPromise(
      AtomRegistry.getResult(registry, stepRows, { suspendOnWaiting: true })
    );
  };
  await read();
  const stopped = { kind: "stopped", why: "It ended." } as const;
  const failed = { [`${SERVICE}/main`]: "Chat did not answer. Try again." };
  registry.set(phases, { [SERVICE]: stopped });
  registry.set(forgetProblems, failed);
  await console.fire("connect::accounts::on-checks-finished", {});
  await read();
  assert.equal(reads, 2);
  assert.deepEqual(phaseIn(registry), stopped);
  assert.deepEqual(registry.get(forgetProblems), failed);
});

test("an account event settles a row that only said another page had it; this page's own sign-in goes on", async () => {
  const console = steps({
    elsewhere: { why: "Chat is being signed in on another page." },
  });
  const registry = console.registry();
  registry.mount(phases);
  registry.mount(stepRows);
  await drive(registry, { kind: "start" });
  assert.equal(phaseIn(registry).kind, "elsewhere");
  await console.fire("connect::accounts::on-changed", {
    account: "main",
    at: "2026-12-19T00:00:00.000Z",
    message: "Chat is connected.",
    service: SERVICE,
    status: "connected",
  });
  assert.deepEqual(phaseIn(registry), IDLE);
});

test("an answer that nothing was decided keeps the sign-in it asked about, so Try again goes on with it", async () => {
  const console = steps(qr, {
    unavailable: { why: "Chat did not answer, so nothing changed. Try again." },
  });
  const registry = console.registry();
  registry.mount(phases);
  await drive(registry, { kind: "start" });
  const away = phaseIn(registry);
  assert.ok(away.kind === "away", JSON.stringify(away));
  assert.equal(away.signInId, "si-1");
  assert.equal(away.account, "main");
});

test("Cancel while the first step is on its way asks connect to stop this page's sign-in, which has no id yet", async () => {
  // The first step stays on its way for the whole test.
  const never = Effect.runSync(Deferred.make<StepShown>());
  const console = fakeConsole(async (functionId) => {
    if (functionId === "connect::steps::step") {
      return await Effect.runPromise(Deferred.await(never));
    }
    return functionId === "connect::steps::cancel"
      ? { cancelled: true }
      : { services: [] };
  });
  const registry = console.registry();
  registry.mount(phases);
  registry.set(driveOf(SERVICE), { kind: "start" });
  assert.equal(phaseIn(registry).kind, "asking");
  registry.set(cancelOf(SERVICE), null);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, cancelOf(SERVICE), {
      suspendOnWaiting: true,
    })
  );
  assert.deepEqual(
    console.calls.flatMap((each) =>
      each.functionId === "connect::steps::cancel" ? [each.payload] : []
    ),
    [{ page: PAGE, service: SERVICE }]
  );
  assert.deepEqual(phaseIn(registry), IDLE);
});

test("Start here instead asks again for the account this page asked to sign in again", async () => {
  const console = steps(
    { elsewhere: { why: "Chat is being signed in on another page." } },
    { account: "work", done: { name: "me" } }
  );
  const registry = console.registry();
  registry.mount(phases);
  await drive(registry, { account: "work", kind: "start" });
  const phase = phaseIn(registry);
  assert.ok(phase.kind === "elsewhere" && phase.account === "work");
  await drive(registry, {
    account: phase.account,
    kind: "start",
    replace: true,
  });
  assert.deepEqual(asked(console, "connect::steps::step").at(-1), {
    account: "work",
    page: PAGE,
    replace: true,
    service: SERVICE,
  });
});

test("a row whose worker went stops offering a sign-in as soon as the engine says so, or a step finds it gone", async () => {
  let ready = true;
  const console = fakeConsole((functionId) => {
    if (functionId === "connect::steps::list") {
      return {
        services: [
          {
            accounts: [
              {
                account: "main",
                name: "+41 79 000 00 01",
                status: "connected",
              },
            ],
            accounts_kept: "several",
            id: SERVICE,
            name: "Chat",
            reach: ready ? "running" : "not_running",
            worker: "chat-bridge",
          },
        ],
      };
    }
    if (functionId === "connect::steps::step") {
      return {
        unavailable: {
          why: "Chat cannot sign in right now: it is not running here. Try again once it is.",
        },
      };
    }
    throw new Error(`not connect's: ${functionId}`);
  });
  const registry = console.registry();
  registry.mount(stepRows);
  const readyNow = async () => {
    const rows = await Effect.runPromise(
      AtomRegistry.getResult(registry, stepRows, { suspendOnWaiting: true })
    );
    return rows.services[0]?.reach === "running";
  };
  assert.equal(await readyNow(), true);
  // The worker goes: the engine says so, and the row reads again.
  ready = false;
  await console.fire(stepsWorkersChanged.id, {});
  assert.equal(await readyNow(), false);
  // A page that missed it learns it from the step it asked for.
  ready = true;
  await readyNow();
  ready = false;
  const lists = asked(console, "connect::steps::list").length;
  registry.mount(phases);
  await drive(registry, { kind: "start" });
  assert.ok(asked(console, "connect::steps::list").length > lists);
  assert.equal(await readyNow(), false);
});

test("why a row stopped stays while the row is as it was, and goes once its accounts or its worker change", async () => {
  let accounts: {
    account: string;
    name: string;
    status: "connected" | "needs_sign_in";
  }[] = [];
  const console = fakeConsole((functionId) => {
    if (functionId === "connect::steps::list") {
      return {
        services: [
          {
            accounts,
            accounts_kept: "one",
            id: SERVICE,
            name: "Chat",
            reach: "running",
            worker: "chat-bridge",
          },
        ],
      };
    }
    if (functionId === "connect::steps::step") {
      return {
        refused: { why: "Chat did not finish the sign-in. Start again." },
      };
    }
    throw new Error(`not connect's: ${functionId}`);
  });
  const registry = console.registry();
  registry.mount(phases);
  const rowsRead = async () => {
    registry.refresh(stepRows);
    await Effect.runPromise(
      AtomRegistry.getResult(registry, stepRows, { suspendOnWaiting: true })
    );
  };
  await drive(registry, { kind: "start" });
  assert.equal(registry.get(phases)[SERVICE]?.kind, "stopped");
  // The rows' first read sees the row as it is: nothing changed, so what it said stays.
  registry.mount(rowsSettle);
  await rowsRead();
  assert.equal(registry.get(phases)[SERVICE]?.kind, "stopped");
  // Read again as it was: what it said is still true.
  await rowsRead();
  assert.equal(registry.get(phases)[SERVICE]?.kind, "stopped");
  // An account came: it has nothing true left to say.
  accounts = [
    { account: "main", name: "+41 79 000 00 01", status: "connected" },
  ];
  await rowsRead();
  assert.deepEqual(registry.get(phases)[SERVICE], IDLE);
  // Why a removal did not go through stays while the row is as it was, and goes once it changes.
  registry.set(forgetProblems, {
    [`${SERVICE}/main`]: "Chat did not answer the sign-out.",
    "another-service/main": "Another did not answer.",
  });
  await rowsRead();
  assert.deepEqual(Object.keys(registry.get(forgetProblems)), [
    `${SERVICE}/main`,
    "another-service/main",
  ]);
  accounts = [
    { account: "main", name: "+41 79 000 00 01", status: "needs_sign_in" },
  ];
  await rowsRead();
  assert.deepEqual(registry.get(forgetProblems), {
    "another-service/main": "Another did not answer.",
  });
});

test("a named start sends the name the person gave as the account", async () => {
  const console = steps({
    account: "work",
    done: { name: "+41 79 000 00 01" },
  });
  const registry = console.registry();
  registry.mount(phases);
  await drive(registry, { account: "work", kind: "start" });
  assert.deepEqual(asked(console, "connect::steps::step"), [
    { account: "work", page: PAGE, service: SERVICE },
  ]);
});

test("Rename sends the account and the title, and says why when connect kept no such account", async () => {
  const console = steps();
  const registry = console.registry();
  registry.mount(renameProblems);
  const renaming = async (account: string, title: string) => {
    registry.set(renameStepAccount, { account, service: SERVICE, title });
    await Effect.runPromise(
      AtomRegistry.getResult(registry, renameStepAccount, {
        suspendOnWaiting: true,
      })
    );
  };
  await renaming("work", "Work phone");
  assert.deepEqual(registry.get(renameProblems), {});
  await renaming("gone", "Old phone");
  assert.deepEqual(registry.get(renameProblems), {
    [`${SERVICE}/gone`]: "It was not renamed: it is no longer here.",
  });
  assert.deepEqual(asked(console, "connect::steps::rename"), [
    { account: "work", service: SERVICE, title: "Work phone" },
    { account: "gone", service: SERVICE, title: "Old phone" },
  ]);
  // Asked again, the account's earlier problem goes first.
  await renaming("gone", "Old phone");
  assert.equal(Object.keys(registry.get(renameProblems)).length, 1);
});

const ROW: StepRow = {
  accounts: [
    { account: "main", name: "+41 79 000 00 01", status: "connected" },
    {
      account: "work",
      name: "+41 79 000 00 02",
      status: "connected",
      title: "Work phone",
    },
    { account: "account-3", name: "", status: "connected", title: "old" },
    { account: "account-4", name: "", status: "connected" },
  ],
  accounts_kept: "several",
  id: SERVICE,
  name: "Chat",
  reach: "running",
  worker: "chat-bridge",
};

test("an account is titled by the name the person gave, who it is under it; until named, who it is", () => {
  const [unnamed, named, nameless, bare] = ROW.accounts;
  assert.ok(unnamed && named && nameless && bare);
  assert.deepEqual(stepAccountTitle(unnamed, "Chat"), {
    title: "+41 79 000 00 01",
  });
  assert.deepEqual(stepAccountTitle(named, "Chat"), {
    title: "Work phone",
    who: "+41 79 000 00 02",
  });
  assert.deepEqual(stepAccountTitle(nameless, "Chat"), { title: "old" });
  assert.deepEqual(stepAccountTitle(bare, "Chat"), { title: "Chat account" });
  // A name the same as who it is says it once.
  assert.deepEqual(
    stepAccountTitle({ ...unnamed, title: "+41 79 000 00 01" }, "Chat"),
    { title: "+41 79 000 00 01" }
  );
});

test("a new account's name and a Rename are checked as connect takes them", () => {
  const [unnamed, named] = ROW.accounts;
  assert.ok(unnamed && named);
  assert.equal(tidyTitle("  Work\u0007phone \n"), "Work phone");
  assert.equal(
    whyNotStepTitle(ROW, unnamed, ""),
    "Give it a name, such as work or personal."
  );
  assert.equal(
    whyNotStepTitle(ROW, unnamed, "w".repeat(65)),
    "Keep it to 64 characters."
  );
  assert.equal(
    whyNotStepTitle(ROW, named, "Work phone"),
    "It has that name already."
  );
  assert.equal(
    whyNotStepTitle(ROW, unnamed, "Work phone"),
    "Chat has an account called Work phone already."
  );
  assert.equal(whyNotStepTitle(ROW, unnamed, "Personal"), null);
  const login = {
    account: unnamed.account,
    name: "chat-login",
    status: "connected" as const,
  };
  assert.equal(
    whyNotStepTitle(
      { ...ROW, accounts: [login, named] },
      named,
      "chat-login",
      true
    ),
    "Chat has an account called Account 1 already."
  );
});

test("a step waiting for input stops if the account was removed elsewhere", async ({
  onTestFinished,
}) => {
  const console = fakeConsole((id) => {
    if (id === "connect::steps::list") {
      return { services: [ROW] };
    }
    if (id === "connect::steps::step") {
      return {
        account: "work",
        ask: [{ kind: "code", label: "Code", name: "code" }],
        attempt: "step-attempt",
        sign_in_id: "si-2",
      };
    }
    assert.equal(id, "connect::accounts::attempt");
    return {
      state: "failed",
      service: SERVICE,
      reason: { key: "steps.removed", text: "not the page's words" },
    };
  });
  const registry = console.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(rowsSettle);
  await Effect.runPromise(AtomRegistry.getResult(registry, stepRows));
  const stopped = Promise.withResolvers<true>();
  onTestFinished(
    registry.subscribe(phases, (current) => {
      if (current[SERVICE]?.kind === "stopped") {
        stopped.resolve(true);
      }
    })
  );
  await drive(registry, { kind: "start", account: "work" });
  await stopped.promise;
  assert.deepEqual(asked(console, "connect::accounts::attempt"), [
    { attempt: "step-attempt" },
  ]);
  assert.deepEqual(phaseIn(registry), {
    kind: "stopped",
    why: "The Chat account was removed.",
  });
});
