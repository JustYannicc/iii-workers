// What the Remove dialog is told: the numbers of the workers whose services the account has on, in
// the words of their descriptions, and whether all of them answered. The workers are stand-ins; the accounts are connect's.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { accountRemovalCostsLive } from "../src/removal-asked.ts";
import { fromConnect, removalCosts } from "../src/removal-costs.ts";
import { sayingOf } from "../src/said.ts";
import type { Said } from "../src/said.ts";
import { whyNotWords } from "../src/service-choice.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const words = (what: string) => ({
  one: `This also cancels 1 ${what}.`,
  several: `This also cancels {count} ${what}s.`,
});
const mail: Service = {
  ...provider.service,
  suite: { id: "office", name: "Office" },
  removal_costs: [
    { id: "mails", ...words("planned mail") },
    { id: "notes", ...words("note") },
  ],
};
/** A second service of the same sign-in, of another worker. */
const files: Service = {
  ...mail,
  id: `${mail.id}-files`,
  name: "Files",
  removal_costs: [{ id: "uploads", ...words("upload") }],
};

type Counts = Readonly<Record<string, number>>;

/** What connect answers its page for an account with these services, by what each worker counts. */
const told = async (
  counts: Readonly<Record<string, Effect.Effect<Counts>>>,
  on: readonly Service[] = [mail],
  /** The account as it is kept when the person opens Remove. */
  then: (record: AccountRecord) => AccountRecord = (record) => record,
  /** What else has happened by then. */
  later: Effect.Effect<unknown, unknown, IIIWorker> = Effect.void,
  /** The services the person is about to turn off, instead of removing the account. */
  turningOff?: readonly string[]
) => {
  const asked: {
    readonly at: string;
    readonly by: string;
    readonly id: string;
  }[] = [];
  let connectedAt = "";
  const workers = serve(
    ...Object.entries(counts).map(([worker, count]) =>
      implement(removalCosts(worker), ({ account_id, connected_at }) =>
        Effect.gen(function* answered() {
          asked.push({ at: connected_at, by: worker, id: account_id });
          return { counts: yield* count };
        })
      )
    )
  );
  const w = makeWorld();
  const { close, run } = open(w);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* asking() {
      for (const service of on) {
        yield* connect(provider, "work", service);
      }
      w.changeAccount("office", "work", (record) => {
        connectedAt = record.connected_at;
        return then(record);
      });
      yield* later;
      const about = { account: "work", service: mail.id };
      return yield* accountRemovalCostsLive.handler(
        turningOff === undefined ? about : { ...about, turning_off: turningOff }
      );
    }).pipe(
      Effect.provide(Layer.fresh(workers)),
      Effect.provideService(PinnedOwners, {
        [files.id]: "files",
        [mail.id]: "mail",
        [`${mail.id}-twin`]: "mail",
      })
    )
  );
  assert.ok(exit._tag === "Success", String(exit));
  return { asked, connectedAt, said: exit.value };
};

test("each kind there is any of is said in its description's words, asked by the account's own id and time", async () => {
  const { asked, connectedAt, said } = await told({
    mail: Effect.succeed({ mails: 3, notes: 1 }),
  });
  assert.deepEqual(said, {
    complete: true,
    says: ["This also cancels 3 planned mails.", "This also cancels 1 note."],
  });
  assert.equal(asked.length, 1);
  assert.match(asked[0]?.id ?? "", /^[\da-f-]{36}$/u);
  assert.equal(asked[0]?.at, connectedAt);
});

test("nothing planned says nothing", async () => {
  const { said } = await told({ mail: Effect.succeed({ mails: 0, notes: 0 }) });
  assert.deepEqual(said, { complete: true, says: [] });
});

test("a worker that fails, takes too long or leaves a kind out makes the answer incomplete", async () => {
  const answers = [
    Effect.die(new Error("state is away")),
    Effect.never,
    Effect.succeed({ mails: 1 }),
  ];
  const results = await Promise.all(
    answers.map(async (answer) => await told({ mail: answer }))
  );
  assert.deepEqual(
    results.map(({ said }) => said),
    [
      { complete: false, says: [] },
      { complete: false, says: [] },
      { complete: false, says: ["This also cancels 1 planned mail."] },
    ]
  );
});

test("one worker of two not answering leaves what the other said", async () => {
  const { asked, said } = await told(
    { files: Effect.never, mail: Effect.succeed({ mails: 2, notes: 0 }) },
    [mail, files]
  );
  assert.deepEqual(asked.map(({ by }) => by).toSorted(), ["files", "mail"]);
  assert.deepEqual(said, {
    complete: false,
    says: ["This also cancels 2 planned mails."],
  });
});

test("a service switched off for the account is asked all the same", async () => {
  const { asked, said } = await told(
    { mail: Effect.succeed({ mails: 3, notes: 0 }) },
    [mail],
    (record) => ({ ...record, on: {} })
  );
  assert.equal(asked.length, 1);
  assert.deepEqual(said, {
    complete: true,
    says: ["This also cancels 3 planned mails."],
  });
});

test("a service with nothing to count is not asked", async () => {
  const { removal_costs: _, ...quiet } = mail;
  const { asked, said } = await told({ mail: Effect.never }, [quiet]);
  assert.deepEqual(asked, []);
  assert.deepEqual(said, { complete: true, says: [] });
});

test("a service that is on and has moved to a suite of its own since is asked too", async () => {
  const moved: Service = { ...files, suite: { id: "store", name: "Store" } };
  const { asked, said } = await told(
    {
      files: Effect.succeed({ uploads: 2 }),
      mail: Effect.succeed({ mails: 0, notes: 0 }),
    },
    [mail, files],
    undefined,
    services.set(moved.id, moved)
  );
  assert.deepEqual(asked.map(({ by }) => by).toSorted(), ["files", "mail"]);
  assert.equal(new Set(asked.map(({ id }) => id)).size, 1);
  assert.deepEqual(said, {
    complete: true,
    says: ["This also cancels 2 uploads."],
  });
});

test("a service that is on and no longer described leaves the answer incomplete", async () => {
  const { said } = await told(
    { mail: Effect.succeed({ mails: 0, notes: 0 }) },
    [mail],
    (record) => ({
      ...record,
      on: { ...record.on, gone: provider.service.api.base_url },
    })
  );
  assert.deepEqual(said, { complete: false, says: [] });
});

test("a worker with two services is asked once, and a kind both name is said once", async () => {
  const twin: Service = { ...mail, id: `${mail.id}-twin`, name: "Twin" };
  const { asked, said } = await told(
    { mail: Effect.succeed({ mails: 2, notes: 0 }) },
    [mail, twin]
  );
  assert.equal(asked.length, 1);
  assert.deepEqual(said, {
    complete: true,
    says: ["This also cancels 2 planned mails."],
  });
});

const offWords = (what: string) => ({
  one: `1 ${what} won't go out while it is off.`,
  several: `{count} ${what}s won't go out while it is off.`,
});
/** Its mails wait for it to be on; its notes end with the account alone. */
const mailWithOff: Service = {
  ...mail,
  removal_costs: [
    { id: "mails", ...words("planned mail"), off: offWords("planned mail") },
    { id: "notes", ...words("note") },
  ],
};
const filesWithOff: Service = {
  ...files,
  removal_costs: [
    { id: "uploads", ...words("upload"), off: offWords("upload") },
  ],
};

test("turning one service off asks its worker alone, and says only what being off ends, in those words", async () => {
  const { asked, connectedAt, said } = await told(
    // It cannot count its notes: nobody asked about those.
    {
      files: Effect.die(new Error("not asked")),
      mail: Effect.succeed({ mails: 3 }),
    },
    [mailWithOff, filesWithOff],
    undefined,
    undefined,
    [mail.id]
  );
  assert.deepEqual(said, {
    complete: true,
    says: ["3 planned mails won't go out while it is off."],
  });
  assert.deepEqual(
    asked.map(({ at, by }) => ({ at, by })),
    [{ at: connectedAt, by: "mail" }]
  );
  const both = await told(
    {
      files: Effect.succeed({ uploads: 1 }),
      mail: Effect.succeed({ mails: 0 }),
    },
    [mailWithOff, filesWithOff],
    undefined,
    undefined,
    [mail.id, files.id]
  );
  assert.deepEqual(both.said, {
    complete: true,
    says: ["1 upload won't go out while it is off."],
  });
});

test("turning off what is off already, or what has no words for it, asks nobody", async () => {
  const already = await told(
    { mail: Effect.succeed({ mails: 3 }) },
    [mailWithOff],
    (record) => ({ ...record, on: {} }),
    undefined,
    [mail.id]
  );
  const wordless = await told(
    { mail: Effect.succeed({ mails: 3, notes: 1 }) },
    [mail],
    undefined,
    undefined,
    [mail.id]
  );
  for (const { asked, said } of [already, wordless]) {
    assert.deepEqual(asked, []);
    assert.deepEqual(said, { complete: true, says: [] });
  }
});

test("a worker that does not answer before its service goes off makes the answer incomplete", async () => {
  const { said } = await told(
    { mail: Effect.never },
    [mailWithOff],
    undefined,
    undefined,
    [mail.id]
  );
  assert.deepEqual(said, { complete: false, says: [] });
});

const idOf = (said: Said | undefined) =>
  said === undefined ? undefined : sayingOf(said).id;

test("the words are held to what a description may say, with a place for the number", () => {
  const having = (several: string) =>
    whyNotWords({
      ...mail,
      removal_costs: [{ ...words("mail"), id: "mails", several }],
    });
  assert.equal(whyNotWords(mail), undefined);
  for (const bad of [
    "This cancels some mails.",
    "{count} mails, see mail.example.com.",
    "{count} of {count} mails.",
  ]) {
    assert.equal(idOf(having(bad)), "services.removal-costs", bad);
  }
  const off = (one: string, several: string) =>
    idOf(
      whyNotWords({
        ...mail,
        removal_costs: [
          { ...words("mail"), id: "mails", off: { one, several } },
        ],
      })
    );
  assert.equal(whyNotWords(mailWithOff), undefined);
  for (const [one, several] of [
    ["See mail.example.com.", "{count} mails wait."],
    ["1 mail waits.", "Some mails wait."],
    ["1 mail waits.", "{count} of {count} mails wait."],
  ] as const) {
    assert.equal(off(one, several), "services.removal-costs", several);
  }
  const twice = whyNotWords({
    ...mail,
    removal_costs: [
      { ...words("mail"), id: "mails" },
      { ...words("letter"), id: "mails" },
    ],
  });
  assert.equal(idOf(twice), "services.removal-costs");
  assert.match(twice?.text ?? "", /removal_costs.*\{count\}/u);
});

test("a worker's own answer is for connect alone", async () => {
  const guarded = serve(
    implement(removalCosts("mail"), () =>
      fromConnect.pipe(Effect.as({ counts: {} }))
    )
  );
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const refused = await run(
    Effect.result(
      call(removalCosts("mail"), { account_id: "any", connected_at: "then" })
    ).pipe(Effect.provide(guarded))
  );
  assert.ok(refused._tag === "Success" && refused.value._tag === "Failure");
  assert.equal(refused.value.failure._tag, "NotConnect");
  assert.match(refused.value.failure.message, /^only connect may ask this/u);
});
