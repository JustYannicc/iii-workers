import assert from "node:assert/strict";

import { Effect, Exit, Option, Schema } from "effect";
import { call, eventText } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { keyOf, saveAccount, services, setDefault } from "../src/accounts.ts";
import {
  getAccount,
  listAccounts,
  reportAccount,
  stepsForget,
  stepsRename,
  stepsStep,
} from "../src/contracts.ts";
import { getAccountLive } from "../src/functions.ts";
import { defineService } from "../src/kit.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { stepsListLive } from "../src/steps-manage.ts";
import { accountKey, stepAccounts } from "../src/steps-records.ts";
import { PUBLIC_URL } from "./harness.ts";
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
    success(
      await steps.run(
        call(stepsRename, { account: "work", service: SERVICE, title })
      )
    );
    const expected = { ...phone, account: "work", display_name: display };
    assert.deepEqual(await listed(steps), [expected]);
    assert.deepEqual(await get(steps, "work"), expected);
  };
  await rename("Office");
  await rename("Desk");
  await rename(IDENTITY.name, "work");
  await rename("Desk +41-79-000-00-01", "work");
  // Without a title nobody named it: not even by the name it was connected under.
  success(
    await steps.run(call(stepsRename, { account: "work", service: SERVICE }))
  );
  const unnamed = Option.getOrThrow(
    success(await steps.run(stepAccounts.get(accountKey(SERVICE, "work"))))
  );
  assert.deepEqual([unnamed.title, unnamed.named], [undefined, undefined]);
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

test("a report that the service was not reached, or holds the account back, takes no sign-in from it and tells nobody", async () => {
  const steps = stepsWorld({ caller: WORKER });
  onTestFinished(steps.close);
  const key = accountKey(SERVICE, "a");
  const record = {
    account: "a",
    checked_at: "2026-01-02T00:00:00.000Z",
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "71", name: "71" },
    service: SERVICE,
    status: "connected",
  } as const;
  success(await steps.run(stepAccounts.set(key, record)));
  const raised = steps.world.events.length;
  const reported = async (
    kind?: "held_by_service" | "service_unavailable" | "sign_in_again"
  ) => {
    success(
      await steps.run(
        call(reportAccount, {
          account: "a",
          ...(kind === undefined ? undefined : { kind }),
          ok: kind === undefined,
          service: SERVICE,
        })
      )
    );
    // Read as the page's function answers it, whoever this world's caller is.
    const { services: rows } = success(
      await steps.run(stepsListLive.handler({}))
    );
    const [account] = rows[0]?.accounts ?? [];
    assert.ok(account);
    return account;
  };
  const away = await reported("service_unavailable");
  assert.equal(away.status, "connected");
  assert.equal(away.reason_key, "steps.report.unavailable");
  // Nobody was reached, so the last answer is still the last.
  assert.equal(away.checked_at, record.checked_at);
  const held = await reported("held_by_service");
  assert.equal(held.status, "connected");
  assert.equal(held.reason_key, "steps.report.held");
  assert.equal(
    held.reason,
    "Chat is holding this account back. Open Chat to see what it wants."
  );
  // Not reached since: it is held back until its service says otherwise.
  const still = await reported("service_unavailable");
  assert.equal(still.reason_key, "steps.report.held");
  const works = await reported();
  assert.deepEqual([works.status, works.reason], ["connected", undefined]);
  assert.equal(steps.world.events.length, raised);
  // One that needs a sign-in goes on needing it, whatever could not be reached.
  await reported("sign_in_again");
  const waits = await reported("service_unavailable");
  assert.equal(waits.status, "needs_sign_in");
  assert.equal(waits.reason_key, "steps.report.sign-in-again");
  assert.equal(steps.world.events.length, raised + 1);
});

test("a worker's warning that the service will end an account shows its first day in both lists until it is withdrawn", async () => {
  const steps = stepsWorld({ caller: WORKER });
  onTestFinished(steps.close);
  const far = "2099-12-22T08:00:00.000Z";
  const report = async (endsAt?: string) =>
    success(
      await steps.run(
        call(reportAccount, {
          account: "a",
          ...(endsAt === undefined ? undefined : { ends_at: endsAt }),
          ok: true,
          service: SERVICE,
        })
      )
    );
  const shown = async () => {
    const [row] = await listed(steps, { service: SERVICE });
    return row?.ends;
  };
  success(
    await steps.run(
      stepAccounts.set(accountKey(SERVICE, "a"), {
        account: "a",
        connected_at: "2026-01-01T00:00:00.000Z",
        identity: { id: "71", name: "71" },
        service: SERVICE,
        status: "connected",
      })
    )
  );
  const raised = steps.world.events.length;
  await report(far);
  // A bridge that restarted warns anew, two days from then: the day first said stands.
  await report("2099-12-25T08:00:00.000Z");
  const ends = { at: far, latest: false, open_app: true, soon: true };
  assert.deepEqual(await shown(), ends);
  const one = await get(steps, "a");
  assert.deepEqual(one.ends, ends);
  await report();
  assert.equal(await shown(), undefined);
  // It worked all along, so nobody is told its state changed.
  assert.equal(steps.world.events.length, raised);
});

test("forget removes the account from both reads", async () => {
  const steps = opened();
  assert.ok("done" in (await signIn(steps)));
  assert.deepEqual(await get(steps), phone);
  success(
    await steps.run(
      call(stateSet, {
        key: keyOf(SERVICE, "main"),
        scope: "connect.told",
        value: { signed_out: { seen_at: 1, told_at: 1 } },
      })
    )
  );
  assert.equal(steps.world.records("connect.told").length, 1);
  success(
    await steps.run(call(stepsForget, { account: "main", service: SERVICE }))
  );
  assert.deepEqual(await listed(steps), []);
  // An account linked under the name later is told of anew.
  assert.deepEqual(steps.world.records("connect.told"), []);
  const missing = await missingAccount(steps, "main");
  assert.deepEqual(missing.available, []);
});

const ordinaryRecord = (service: string, account = "main") =>
  ({
    account,
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "ordinary", name: "Ordinary" },
    scopes: [],
    service,
    status: "connected",
  }) as const;

const ordinary = (service: string, account?: string) =>
  saveAccount(ordinaryRecord(service, account));

const olderAccount = stepAccounts.set(accountKey(SERVICE, "Main"), {
  account: "Main",
  connected_at: "2025-01-01T00:00:00.000Z",
  identity: IDENTITY,
  service: SERVICE,
  status: "needs_sign_in",
});

test("an older invalid label leaves the other accounts readable and both stores intact", async () => {
  const steps = opened();
  await signIn(steps);
  success(await steps.run(ordinary("alpha")));
  const expected = await listed(steps);
  assert.equal(expected.length, 2);
  assert.deepEqual(expected[1], phone);

  success(await steps.run(olderAccount));
  const stored = () => [
    steps.world.records("connect.step-accounts"),
    steps.world.records("connect.accounts"),
  ];
  const before = structuredClone(stored());
  assert.deepEqual(await listed(steps), expected);
  assert.deepEqual(await listed(steps, { service: SERVICE }), [phone]);
  assert.deepEqual(await listed(steps, { needs_person: true }), []);
  assert.deepEqual(stored(), before);
  assert.ok(!eventText(steps.events).includes("Main"));
});

test("an invalid label alone cannot make another account the default", async () => {
  const steps = opened();
  success(await steps.run(olderAccount));
  assert.deepEqual(await listed(steps), []);
  success(await steps.run(ordinary(SERVICE, "old")));
  const rows = await listed(steps);
  assert.deepEqual(
    rows.map((row) => [row.account, row.default]),
    [["old", false]]
  );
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

const mail = (suite: string) =>
  ({
    api: { base_url: "https://api.example.com" },
    auth: { in: "header", name: "x-api-key", type: "api_key" },
    id: "chat-mail",
    name: "Mail",
    suite: { id: suite, name: "Chat" },
  }) as const;

test("an account with nothing on is in its suite's list and in no member's", async () => {
  const steps = opened();
  const member = mail("office");
  success(await steps.run(services.set(member.id, member)));
  success(await steps.run(ordinary("office")));
  assert.deepEqual(await listed(steps, { service: member.id }), []);
  const rows = await listed(steps, { service: "office" });
  assert.deepEqual(
    rows.map((row) => [row.account, row.default]),
    [["main", true]]
  );
  const chosen = await get(steps, undefined, member.id);
  assert.equal(chosen.account, "main");
});

test.each(["alpha", "zulu"])(
  "get requires a registered service and returns only its website when %s is linked",
  async (linked) => {
    const steps = opened();
    const suite = "office";
    const member = mail(suite);
    const accountId = "17c8f989-bb2f-4b1b-9b66-f56b05e7a64a";
    const scenario = Effect.gen(function* readSuite() {
      yield* services.set(member.id, member);
      yield* services.set(linked, { ...member, id: linked, name: "Files" });
      yield* services.set("website", {
        api: { base_url: "https://site.example.com" },
        auth: { site: "website", type: "web_session" },
        connecting: { part_of: linked },
        id: "website",
        name: "Files website",
      });
      yield* saveAccount({
        ...ordinaryRecord(suite),
        account_id: accountId,
        on: { [member.id]: member.api.base_url, [linked]: member.api.base_url },
      });
      yield* saveAccount({
        ...ordinaryRecord("website", "work"),
        web_app: { account_id: accountId, service: linked },
      });
      for (const label of [undefined, "main"]) {
        const files = yield* getAccountLive.handler(ref(label, linked));
        const inbox = yield* getAccountLive.handler(ref(label, member.id));
        assert.deepEqual(files.web_accounts, { website: "work" });
        assert.equal(inbox.web_accounts, undefined);
        const failure = yield* Effect.flip(
          getAccountLive.handler(ref(label, suite))
        );
        assert.equal(failure._tag, "UnknownService");
        assert.equal(failure.service, suite);
      }
    });
    success(
      await steps.run(
        scenario.pipe(
          Effect.provideService(PinnedOwners, {
            [linked]: "files",
            website: "files",
          })
        )
      )
    );
  }
);

test("a member and its suite list the same worker sign-in that get selects", async () => {
  const steps = opened();
  const member = mail(SERVICE);
  success(await steps.run(services.set(member.id, member)));
  await signIn(steps);
  const check = async (service: string) => {
    assert.deepEqual(await listed(steps, { service }), [phone]);
    assert.deepEqual(await get(steps, undefined, service), phone);
  };
  await check(SERVICE);
  await check(member.id);
});

test("a missing ordinary account through a member keeps its sign-in link in get and the service kit", async () => {
  const steps = opened();
  const member = mail(SERVICE);
  success(await steps.run(services.set(member.id, member)));
  const kit = defineService(member);
  const check = async (account?: string) => {
    const missing = success(
      await steps.run(Effect.flip(call(getAccount, ref(account, member.id))))
    );
    const throughKit = success(await steps.run(Effect.flip(kit.find(account))));
    for (const failure of [missing, throughKit]) {
      assert.equal(failure._tag, "AccountNotFound");
      assert.ok("sign_in_url" in failure);
      assert.equal(failure.service, SERVICE);
      assert.deepEqual(failure.available, []);
      assert.equal(
        failure.sign_in_url,
        `${PUBLIC_URL}/connect/start?service=${member.id}&account=${account ?? "main"}`
      );
    }
  };
  await check();
  await check("work");
});

test("a member with two different labels across stores still needs a name", async () => {
  const steps = opened();
  const member = mail(SERVICE);
  success(await steps.run(services.set(member.id, member)));
  await signIn(steps);
  success(await steps.run(ordinary(SERVICE, "old")));
  const failure = success(
    await steps.run(Effect.flip(defineService(member).find()))
  );
  assert.equal(failure._tag, "AccountNotFound");
  assert.deepEqual(failure.available, ["main", "old"]);
  assert.equal(
    failure.sign_in_url,
    `${PUBLIC_URL}/connect/start?service=${member.id}`
  );
});

test("a saved default selects exactly one label across both stores for list and get", async () => {
  const steps = opened();
  await signIn(steps);
  success(await steps.run(ordinary(SERVICE, "old")));
  const member = mail(SERVICE);
  success(await steps.run(services.set(member.id, member)));
  const choose = async (chosen: string) => {
    success(await steps.run(setDefault(SERVICE, chosen)));
    const rows = await listed(steps, { service: SERVICE });
    assert.deepEqual(await listed(steps, { service: member.id }), rows);
    assert.deepEqual(rows[0], phone);
    assert.equal(rows.length, 2);
    assert.equal(
      rows.find((row) => row.account === "old")?.default,
      chosen === "old"
    );
    const named = await get(steps, chosen);
    assert.equal(named.account, chosen);
    assert.deepEqual(await get(steps), named);
    assert.deepEqual(await get(steps, undefined, member.id), named);
    const old = await get(steps, "old");
    assert.equal(old.default, chosen === "old");
    assert.deepEqual(await get(steps, "old", member.id), old);
  };
  await choose("old");
  await choose("main");
});
