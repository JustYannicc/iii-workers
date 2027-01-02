// What runs without asking: it is the account's own, whatever the call says. Each sends exactly one
// change, naming nobody, and refuses a field that would.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  createDraft,
  InputRefused,
  MadeNotDraft,
  SpaceNotFound,
  unwatchLabel,
  unwatchPage,
  unwatchSpace,
  watchLabel,
  watchPage,
  watchSpace,
} from "../src/contracts.ts";
import { own } from "../src/own.ts";
import { MADE, make, THERE } from "./confluence-answers.ts";
import { ok, worker } from "./harness.ts";
import { taking } from "./taking.ts";

const V1 = "/rest/api";
const V2 = "/api/v2";
const draft = {
  space: "ENG",
  text: "It drips",
  title: "Attic",
};

/** Each function, a call of it, and the one change it makes. */
const cases = [
  [taking(watchPage), { id: "101" }, `POST ${V1}/user/watch/content/101`],
  [taking(unwatchPage), { id: "101" }, `DELETE ${V1}/user/watch/content/101`],
  [taking(watchSpace), { space: "ENG" }, `POST ${V1}/user/watch/space/ENG`],
  [
    taking(unwatchSpace),
    { space: "65537" },
    `DELETE ${V1}/user/watch/space/ENG`,
  ],
  [
    taking(watchLabel),
    { label: "a/b c" },
    `POST ${V1}/user/watch/label/a%2Fb%20c`,
  ],
  [
    taking(unwatchLabel),
    { label: "roof" },
    `DELETE ${V1}/user/watch/label/roof`,
  ],
  [taking(createDraft), draft, `POST ${V2}/pages`],
] as const;

test("each runs with nobody asked, and makes its one change last", async () => {
  assert.equal(cases.length, own.length);
  const made = await make(
    cases.map(([contract, input]) => ({
      allowed: false,
      answers: { ...MADE, status: "draft" },
      contract,
      input,
      there: THERE,
    }))
  );
  for (const [at, [contract, , change]] of cases.entries()) {
    const { result, sent } = made[at] ?? assert.fail(contract.id);
    assert.equal(
      result._tag,
      "Success",
      `${contract.id}: ${JSON.stringify(result)}`
    );
    assert.equal(sent.at(-1), change);
    assert.deepEqual(
      sent.slice(0, -1).filter((one) => !one.startsWith("GET ")),
      []
    );
    assert.equal(contract.onBehalf, "nobody_else");
  }
});

test("a field that names somebody else, or anything not taken, is refused without repeating it", async () => {
  const strangers = ["accountId", "key", "username", "status", "toString"];
  const made = await make(
    cases.flatMap(([contract, input]) =>
      strangers.map((stranger) => ({
        allowed: true,
        contract,
        input: { ...input, [stranger]: "u-2" },
        there: THERE,
      }))
    )
  );
  for (const [at, { result, sent }] of made.entries()) {
    const stranger = strangers[at % strangers.length] ?? "";
    assert.ok(result._tag === "Failure", stranger);
    assert.match(
      String(result.failure),
      /"…" is not taken here: this is for the account itself only/u
    );
    assert.deepEqual(sent, []);
  }
});

test("the field the engine puts beside a call changes nothing, and one named nearly so is refused", async () => {
  const made = await make(
    cases.flatMap(([contract, input]) =>
      ["_caller_worker_id", "_caller_worker"].map((field) => ({
        allowed: false,
        answers: { ...MADE, status: "draft" },
        contract,
        input: { ...input, [field]: "c-1" },
        there: THERE,
      }))
    )
  );
  for (const [at, [contract, , change]] of cases.entries()) {
    const engines = made[at * 2] ?? assert.fail(contract.id);
    assert.equal(
      engines.result._tag,
      "Success",
      `${contract.id}: ${JSON.stringify(engines.result)}`
    );
    assert.equal(engines.sent.at(-1), change);
    const other = made[at * 2 + 1] ?? assert.fail(contract.id);
    assert.ok(other.result._tag === "Failure");
    assert.match(
      String(other.result.failure),
      /"…" is not taken here: this is for the account itself only/u
    );
    assert.deepEqual(other.sent, []);
  }
});

test("a draft is sent as one, with no field that shares or publishes it", async () => {
  const { run, sent } = worker();
  const made = ok(
    await run(call(createDraft, { ...draft, parent_id: "1001" }))
  );
  assert.equal(made.status, "draft");
  assert.deepEqual(sent.at(-1)?.body, {
    body: { representation: "storage", value: "<p>It drips</p>" },
    parentId: "1001",
    spaceId: "65537",
    status: "draft",
    title: "Attic",
  });
  ok(await run(call(createDraft, { ...draft, kind: "blogpost" })));
  assert.match(sent.map(wentTo).at(-1) ?? "", /^POST .*\/blogposts$/u);
});

test("something Confluence made and does not call a draft is a failure that names it", async () => {
  const [made] = await make([
    {
      allowed: false,
      answers: MADE,
      contract: taking(createDraft),
      input: draft,
      there: THERE,
    },
  ]);
  assert.ok(made?.result._tag === "Failure");
  assert.ok(made.result.failure instanceof MadeNotDraft);
  assert.equal(made.result.failure.id, MADE.id);
});

test("a post under a page, and a space nobody has, are refused before anything is sent", async () => {
  const { run, sent } = worker();
  const post = await run(
    call(createDraft, { ...draft, kind: "blogpost", parent_id: "1001" })
  );
  assert.ok(post._tag === "Failure" && post.failure instanceof InputRefused);
  const nowhere = await run(call(watchSpace, { space: "NOPE" }));
  assert.ok(
    nowhere._tag === "Failure" && nowhere.failure instanceof SpaceNotFound
  );
  assert.ok(sent.every(({ method }) => method === "GET"));
});
