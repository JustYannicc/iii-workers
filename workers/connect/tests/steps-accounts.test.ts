import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { saveAccount, services } from "../src/accounts.ts";
import {
  getAccount,
  listAccounts,
  reportAccount,
  stepsForget,
  stepsRename,
  stepsStep,
} from "../src/contracts.ts";
import { getAccountLive, listAccountsLive } from "../src/functions.ts";
import { accountKey, stepAccounts } from "../src/steps-records.ts";
import {
  IDENTITY,
  OWN_WORDS,
  SERVICE,
  standIn,
  WORKER,
} from "./steps-stand-in.ts";
import { PAGE, stepsWorld } from "./steps-world.ts";
import type { StepsWorld } from "./steps-world.ts";

const opened = (mode: "qr" | "browser" = "qr") => {
  const steps = stepsWorld({ worker: standIn(mode) });
  onTestFinished(steps.close);
  steps.worker.confirmed = true;
  return steps;
};

const success = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const ref = (account?: string, service = SERVICE) =>
  account === undefined ? { service } : { account, service };

const signIn = async (steps: StepsWorld, account?: string) =>
  success(await steps.run(call(stepsStep, { ...ref(account), page: PAGE })));

const listed = async (
  steps: StepsWorld,
  input: typeof listAccounts.input.Type = {}
) => {
  const answer = success(await steps.run(listAccountsLive.handler(input)));
  assert.deepEqual(Schema.encodeSync(listAccounts.output)(answer), answer);
  return answer.accounts;
};

const get = async (steps: StepsWorld, account?: string, service = SERVICE) => {
  const answer = success(
    await steps.run(getAccountLive.handler(ref(account, service)))
  );
  assert.deepEqual(Schema.encodeSync(getAccount.output)(answer), answer);
  return answer;
};

const phone = {
  account: "main",
  display_name: IDENTITY.name,
  identity: IDENTITY,
  service: SERVICE,
  status: "connected",
};

test("a paired phone appears only after confirmation, with just its public fields, and Rename changes both reads", async () => {
  const steps = opened();
  steps.worker.confirmed = false;
  const first = await signIn(steps);
  assert.ok("show" in first && first.show === "qr");
  assert.deepEqual(await listed(steps), []);
  steps.worker.confirmed = true;
  const done = success(
    await steps.run(
      call(stepsStep, {
        page: PAGE,
        service: SERVICE,
        sign_in_id: first.sign_in_id,
      })
    )
  );
  assert.ok("done" in done);
  assert.deepEqual(await listed(steps), [phone]);
  assert.deepEqual(await get(steps), phone);
  success(
    await steps.run(
      call(stepsRename, {
        account: "main",
        service: SERVICE,
        title: "Office phone",
      })
    )
  );
  const renamed = { ...phone, display_name: "Office phone" };
  assert.deepEqual(await listed(steps), [renamed]);
  assert.deepEqual(await get(steps, "main"), renamed);
  assert.deepEqual(steps.world.records("connect.accounts"), []);
});

test("a browser sign-in shows the handle and identity even while its worker is away", async () => {
  const steps = opened("browser");
  const identity = { id: "social:72", name: "@example" };
  steps.worker.identity = identity;
  assert.ok("done" in (await signIn(steps)));
  steps.worker.down = true;
  steps.worker.running = false;
  const row = { ...phone, display_name: identity.name, identity };
  assert.deepEqual(await get(steps, "main"), row);
  assert.deepEqual(await listed(steps, { service: SERVICE }), [row]);
  assert.deepEqual(await listed(steps, { service: "other" }), []);
});

test("three numbers stay separate in label order and need a name for get", async () => {
  const steps = opened();
  const pair = async (account: string, number: string) => {
    const identity = {
      id: `chat:+417900000${number}`,
      name: `+41 79 000 00 ${number}`,
    };
    steps.worker.identity = identity;
    assert.ok("done" in (await signIn(steps, account)));
    const row = { ...phone, account, display_name: account, identity };
    assert.deepEqual(await get(steps, account), row);
    return row;
  };
  const work = await pair("work", "01");
  const home = await pair("home", "02");
  const spare = await pair("spare", "03");
  assert.deepEqual(await listed(steps), [home, spare, work]);
  const missing = success(
    await steps.run(Effect.flip(getAccountLive.handler({ service: SERVICE })))
  );
  assert.equal(missing._tag, "AccountNotFound");
  assert.deepEqual(missing.available, ["home", "spare", "work"]);
});

test("only the account waiting for a person carries connect's phrase, even after restart", async () => {
  const steps = opened();
  assert.ok("done" in (await signIn(steps)));
  steps.worker.forgetDown = true;
  assert.ok("refused" in (await signIn(steps, "second")));
  await steps.restart();
  const waiting = {
    ...phone,
    account: "second",
    display_name: "second",
    reason: {
      key: "steps.sign-out-unanswered",
      text: "Chat did not answer, so this sign-in may still be on. Remove it.",
    },
    status: "needs_sign_in",
  };
  assert.deepEqual(await listed(steps, { needs_person: true }), [waiting]);
  assert.deepEqual(await get(steps, "second"), waiting);
});

test("a worker report renders its phrase and numbers unnamed accounts before filtering", async () => {
  const steps = stepsWorld({ caller: WORKER });
  onTestFinished(steps.close);
  const identity = { id: "72", name: "72" };
  const first = {
    account: "a",
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "71", name: "71" },
    service: SERVICE,
    status: "connected",
  } as const;
  success(
    await steps.run(
      Effect.gen(function* report() {
        yield* stepAccounts.set(accountKey(SERVICE, "a"), first);
        yield* stepAccounts.set(accountKey(SERVICE, "b"), {
          ...first,
          account: "b",
          identity,
        });
        yield* call(reportAccount, {
          account: "b",
          kind: "sign_in_again",
          ok: false,
          reason: OWN_WORDS,
          service: SERVICE,
        });
      })
    )
  );
  const waiting = {
    account: "b",
    display_name: "Chat 2",
    identity,
    reason: {
      key: "steps.report.sign-in-again",
      text: "Chat signed this account out. Sign in again.",
    },
    service: SERVICE,
    status: "needs_sign_in",
  };
  assert.deepEqual(
    await listed(steps, { needs_person: true, service: SERVICE }),
    [waiting]
  );
  assert.deepEqual(await get(steps, "b"), waiting);
});

test("forget removes the account from both reads", async () => {
  const steps = opened();
  assert.ok("done" in (await signIn(steps)));
  assert.deepEqual(await get(steps), phone);
  success(
    await steps.run(call(stepsForget, { account: "main", service: SERVICE }))
  );
  assert.deepEqual(await listed(steps), []);
  const missing = success(
    await steps.run(
      Effect.flip(getAccountLive.handler({ account: "main", service: SERVICE }))
    )
  );
  assert.equal(missing._tag, "AccountNotFound");
  assert.deepEqual(missing.available, []);
});

const ordinary = (service: string, account = "main") =>
  saveAccount({
    account,
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "ordinary", name: "Ordinary" },
    scopes: [],
    service,
    status: "connected",
  });

test("a shared label appears once in service order and the registered sign-in decides which record wins", async () => {
  const steps = opened();
  assert.ok("done" in (await signIn(steps)));
  success(
    await steps.run(
      Effect.gen(function* seed() {
        yield* ordinary("zulu");
        yield* ordinary(SERVICE);
        yield* ordinary("alpha");
        yield* services.set("alpha", {
          api: { base_url: "https://api.example.com" },
          auth: { in: "header", name: "x-api-key", type: "api_key" },
          id: "alpha",
          name: "Alpha",
        });
        yield* stepAccounts.set(accountKey("alpha", "main"), {
          account: "main",
          connected_at: "2026-01-01T00:00:00.000Z",
          identity: IDENTITY,
          service: "alpha",
          status: "needs_sign_in",
        });
      })
    )
  );
  const rows = await listed(steps);
  assert.deepEqual(
    rows.map((row) => row.service),
    ["alpha", SERVICE, "zulu"]
  );
  assert.deepEqual(rows[1], phone);
  assert.deepEqual(await get(steps, "main"), phone);
  assert.equal(rows[0]?.identity.id, "ordinary");
  const alpha = await get(steps, "main", "alpha");
  assert.equal(alpha.identity.id, "ordinary");
  assert.deepEqual(await listed(steps, { needs_person: true }), []);
});

test("a label present only in the accounts store remains readable beside a steps account", async () => {
  const steps = opened();
  assert.ok("done" in (await signIn(steps)));
  success(await steps.run(ordinary(SERVICE, "old")));
  const rows = await listed(steps);
  assert.deepEqual(
    rows.map((row) => row.account),
    ["main", "old"]
  );
  const old = await get(steps, "old");
  assert.equal(old.identity.id, "ordinary");
  const ambiguous = success(
    await steps.run(Effect.flip(getAccountLive.handler({ service: SERVICE })))
  );
  assert.equal(ambiguous._tag, "AccountNotFound");
  assert.deepEqual(ambiguous.available, ["main", "old"]);
});
