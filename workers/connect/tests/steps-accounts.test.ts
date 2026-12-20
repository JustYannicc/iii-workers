import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { call, eventText } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { saveAccount, services, setDefault } from "../src/accounts.ts";
import {
  getAccount,
  listAccounts,
  reportAccount,
  stepsForget,
  stepsRename,
  stepsStep,
} from "../src/contracts.ts";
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

const privateLogin =
  /790000001|79 000 00 01|382bf0dc-0599-4cca-a48b-47c8e3b7d9b7/u;

const checkPrivacy = (steps: StepsWorld, serialized: string) => {
  assert.doesNotMatch(serialized, privateLogin);
  assert.doesNotMatch(eventText(steps.events), privateLogin);
};

const listed = async (
  steps: StepsWorld,
  input: typeof listAccounts.input.Type = {}
) => {
  const answer = success(await steps.run(call(listAccounts, input)));
  assert.deepEqual(Schema.encodeSync(listAccounts.output)(answer), answer);
  checkPrivacy(steps, JSON.stringify(answer));
  return answer.accounts;
};

const get = async (steps: StepsWorld, account?: string, service = SERVICE) => {
  const answer = success(
    await steps.run(call(getAccount, ref(account, service)))
  );
  assert.deepEqual(Schema.encodeSync(getAccount.output)(answer), answer);
  checkPrivacy(steps, JSON.stringify(answer));
  return answer;
};

const missingAccount = async (steps: StepsWorld, account?: string) => {
  const failure = success(
    await steps.run(Effect.flip(call(getAccount, ref(account))))
  );
  assert.equal(failure._tag, "AccountNotFound", failure.message);
  assert.ok(getAccount.error);
  const encoded = Schema.encodeSync(getAccount.error)(failure);
  const missing = Schema.decodeUnknownSync(getAccount.error)(encoded);
  assert.equal(missing._tag, "AccountNotFound");
  assert.equal("sign_in_url" in missing, false);
  checkPrivacy(steps, JSON.stringify([encoded, missing.message]));
  return missing;
};

test("a missing worker account directs the person to Connections before the first sign-in", async () => {
  const steps = opened();
  for (const missing of [
    await missingAccount(steps),
    await missingAccount(steps, "home"),
  ]) {
    assert.deepEqual(missing.available, []);
    assert.match(missing.message, /the Connections page in iii's console/u);
  }
});

test("a missing label beside a worker sign-in directs the person to Connections", async () => {
  const steps = opened();
  await signIn(steps);
  const missing = await missingAccount(steps, "home");
  assert.deepEqual(missing.available, ["main"]);
  assert.match(missing.message, /the Connections page in iii's console/u);
});

const phone = {
  account: "main",
  display_name: "main",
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

test("a browser sign-in keeps its handle private while the worker is away", async () => {
  const steps = opened("browser");
  const identity = { id: "social:72", name: "@example" };
  steps.worker.identity = identity;
  assert.ok("done" in (await signIn(steps)));
  steps.worker.down = true;
  steps.worker.running = false;
  assert.deepEqual(await get(steps, "main"), phone);
  assert.deepEqual(await listed(steps, { service: SERVICE }), [phone]);
  assert.deepEqual(await listed(steps, { service: "other" }), []);
});

test("a title replaces the label without exposing the login, including after Rename", async () => {
  const steps = opened();
  steps.worker.identity = {
    id: "382bf0dc-0599-4cca-a48b-47c8e3b7d9b7",
    name: IDENTITY.name,
  };
  await signIn(steps, "work");
  const rename = async (title: string, display = title) => {
    success(await steps.run(call(stepsRename, { ...ref("work"), title })));
    const expected = { ...phone, account: "work", display_name: display };
    assert.deepEqual(await listed(steps), [expected]);
    assert.deepEqual(await get(steps, "work"), expected);
  };
  await rename("Office");
  await rename("Desk");
  await rename(IDENTITY.name, "work");
  await rename("Desk +41-79-000-00-01", "work");
  const events = eventText(steps.events);
  assert.ok(events.includes(getAccount.id));
  assert.ok(events.includes(listAccounts.id));
});

test("a numeric selector matching the login stays selectable but uses the numbered suite name", async () => {
  const steps = opened();
  const pair = async (account: string) => {
    steps.worker.identity = { id: account, name: account };
    await signIn(steps, account);
  };
  await pair("123456");
  await pair("234567");
  const expected = [
    { ...phone, account: "123456", display_name: "Chat" },
    { ...phone, account: "234567", display_name: "Chat 2" },
  ];
  assert.deepEqual(await listed(steps), expected);
  assert.deepEqual(
    await Promise.all(
      expected.map(async (row) => await get(steps, row.account))
    ),
    expected
  );
});

test("get keeps a worker-driven account's phone number label off its wide event", async () => {
  const steps = opened();
  const number = "41790000002";
  await signIn(steps, number);
  const row = await get(steps, number);
  assert.equal(row.account, number);
  const event = steps.events.find((each) => each.action === getAccount.id);
  assert.ok(event);
  assert.deepEqual(event.connect, { service: SERVICE, worker_driven: true });
  assert.ok(!eventText([event]).includes(number));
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
    return { ...phone, account, display_name: account };
  };
  const work = await pair("work", "01");
  const home = await pair("home", "02");
  const spare = await pair("spare", "03");
  assert.deepEqual(await listed(steps), [home, spare, work]);
  assert.deepEqual(await get(steps, "work"), work);
  const missing = await missingAccount(steps);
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

test("a worker report renders its phrase without the login", async () => {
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
    display_name: "b",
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
  const missing = await missingAccount(steps, "main");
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
  assert.equal(rows[0]?.identity?.id, "ordinary");
  const alpha = await get(steps, "main", "alpha");
  assert.equal(alpha.identity?.id, "ordinary");
  assert.deepEqual(await listed(steps, { needs_person: true }), []);
});

test("two labels across stores need a name when no default was chosen", async () => {
  const steps = opened();
  await signIn(steps);
  success(await steps.run(ordinary(SERVICE, "old")));
  const rows = await listed(steps);
  assert.deepEqual(
    rows.map((row) => [row.account, row.default]),
    [
      ["main", undefined],
      ["old", false],
    ]
  );
  const old = await get(steps, "old");
  assert.equal(old.identity?.id, "ordinary");
  assert.equal(old.default, false);
  assert.deepEqual(await get(steps, "main"), rows[0]);
  const ambiguous = await missingAccount(steps);
  assert.deepEqual(ambiguous.available, ["main", "old"]);
  assert.match(ambiguous.message, /name one: main, old/u);
});

test("a suite member uses the saved steps default even with one ordinary account", async () => {
  const steps = opened();
  const member = "chat-mail";
  await signIn(steps);
  success(
    await steps.run(
      Effect.gen(function* seed() {
        yield* services.set(member, {
          api: { base_url: "https://api.example.com" },
          auth: { in: "header", name: "x-api-key", type: "api_key" },
          id: member,
          name: "Mail",
          suite: { id: SERVICE, name: "Chat" },
        });
        yield* ordinary(SERVICE, "old");
        yield* setDefault(SERVICE, "main");
      })
    )
  );
  const [main, old] = await listed(steps, { service: SERVICE });
  assert.deepEqual(main, phone);
  assert.equal(old?.account, "old");
  assert.equal(old.default, false);
  assert.deepEqual(await get(steps), main);
  assert.deepEqual(await get(steps, undefined, member), main);
  const named = await get(steps, "old", member);
  assert.equal(named.default, old.default);
});

test("a saved default selects exactly one label across both stores for list and get", async () => {
  const steps = opened();
  await signIn(steps);
  success(await steps.run(ordinary(SERVICE, "old")));
  const choose = async (chosen: string) => {
    success(await steps.run(setDefault(SERVICE, chosen)));
    const rows = await listed(steps, { service: SERVICE });
    assert.equal(
      rows.find((row) => row.account === "old")?.default,
      chosen === "old"
    );
    const named = await get(steps, chosen);
    assert.equal(named.account, chosen);
    assert.deepEqual(await get(steps), named);
    const old = await get(steps, "old");
    assert.equal(old.default, chosen === "old");
  };
  await choose("old");
  await choose("main");
});
