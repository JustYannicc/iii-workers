// Both the kit and the run contract check the entire write before a tab opens.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { run } from "../src/contracts.ts";
import { actDigestOf } from "../src/preview.ts";
import type { ApprovedWrite, Step } from "../src/site.ts";
import type { Approval } from "../src/step-shape.ts";
import { withWebSessions } from "../src/testing.ts";
import {
  account,
  build,
  click,
  club,
  go,
  id,
  input,
  pages,
  preview,
  who,
  words,
  write,
} from "./club.ts";

const forbidden = {
  "two act previews": [preview, { ...preview, as: "other" }, click],
  recipient: [{ ...preview, recipient: "label" }, click],
  published: [{ ...preview, published: { content: ["label"] } }, click],
  total: [{ ...preview, total: { amount: "label", currency: "label" } }, click],
  removed: [{ ...preview, removed: ["label"] }, click],
  each: [{ ...preview, each: "form" }, click],
  "another field": [{ ...preview, act: "absent" }, click],
  attribute: [
    { ...preview, fields: { label: { ...click.target, attr: "title" } } },
    click,
  ],
  property: [
    { ...preview, fields: { label: { ...click.target, prop: "value" } } },
    click,
  ],
  "another selector": [preview, { ...click, target: { css: "#other" } }],
  "a text target": [preview, { ...click, target: { text: "Check-in" } }],
  "an intervening step": [preview, who, click],
  "no commit": [preview],
  "another click": [preview, click, { do: "click", target: click.target }],
  fill: [preview, click, { do: "fill", target: click.target, value: "x" }],
  choose: [preview, click, { do: "choose", target: click.target, option: "x" }],
  press: [preview, click, { do: "press", key: "Enter" }],
  prepares: [
    { do: "click", prepares: true, target: click.target },
    preview,
    click,
  ],
  "a preparing GET": [
    { as: "info", do: "json", method: "GET", path: "/desk", prepares: true },
    preview,
    click,
  ],
  "a further request": [
    preview,
    click,
    { as: "post", do: "json", method: "POST", path: "/enter" },
  ],
  "a further page": [preview, click, go],
} satisfies Record<string, readonly Step[]>;

// Even a caller who recomputes a digest for invalid steps cannot run them.
const direct = (
  request: ApprovedWrite,
  mark: Approval["contract"]["on_behalf"],
  fn: string
) => {
  const bare: Approval = {
    account,
    arguments: {},
    contract: { id: fn, on_behalf: mark },
    nonce: "a".repeat(32),
    shows: request.shows,
  };
  const approval =
    request.audience === undefined
      ? bare
      : { ...bare, audience: request.audience };
  const act_digest = actDigestOf(
    club.site.id,
    approval,
    request.steps,
    write,
    words
  );
  return call(run, {
    site: club.site.id,
    intent: { approval: { ...approval, act_digest }, write },
    steps: request.steps,
  });
};

const cases: readonly [
  string,
  ApprovedWrite,
  Approval["contract"]["on_behalf"],
  string,
][] = [
  ["a spend", input, "spends", id],
  ["a deletion", input, "deletes_for_good", id],
  ["an unlisted function", input, "sends", "club::unknown"],
  ["an audience", { ...input, audience: "public" }, "sends", id],
  [
    "words in shows",
    { ...input, shows: { button: { label: "Check-out" } } },
    "sends",
    id,
  ],
  ...Object.entries(forbidden).map(
    ([why, bad]): [string, ApprovedWrite, "sends", string] => [
      why,
      { ...input, steps: bad },
      "sends",
      id,
    ]
  ),
];

for (const [why, request, mark, fn] of cases) {
  test(`both the kit and the runner refuse ${why}`, async ({
    onTestFinished,
  }) => {
    const h = await withWebSessions(club, pages());
    onTestFinished(h.close);
    const kit = await h.run(build(request, mark, fn));
    const runner = await h.run(direct(request, mark, fn));
    assert.ok(
      kit._tag === "Failure" && kit.failure._tag === "NotAllowed",
      String(kit)
    );
    assert.ok(
      runner._tag === "Failure" && runner.failure._tag === "NotAllowed",
      String(runner)
    );
    assert.equal(h.tabs.count, 0);
  });
}

test("a read cannot carry an act even without a click", async ({
  onTestFinished,
}) => {
  const h = await withWebSessions(club, pages());
  onTestFinished(h.close);
  const result = await h.run(club.run({ intent: "read", steps: [preview] }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotAllowed");
  assert.equal(h.tabs.count, 0);
});

test("the digest binds the selector, the function, the nonce and the write text", async ({
  onTestFinished,
}) => {
  const h = await withWebSessions(club, pages());
  onTestFinished(h.close);
  const built = await h.run(build());
  assert.ok(built._tag === "Success");
  const { approval } = built.success;
  const other = { css: "#other" };
  const changed = [
    { ...preview, fields: { label: other } },
    { ...click, target: other },
  ];
  const send = async (held: Approval, steps: readonly Step[], text: string) =>
    await h.run(
      call(run, {
        site: club.site.id,
        intent: { approval: held, write: text },
        steps,
      })
    );
  const selector = await send(approval, changed, write);
  const nonce = await send(
    { ...approval, nonce: "f".repeat(32) },
    input.steps,
    write
  );
  const renamed = await send(approval, input.steps, "Another act");
  const mark = await send(
    { ...approval, contract: { id, on_behalf: "acts_physically" } },
    input.steps,
    write
  );
  for (const result of [selector, nonce, renamed, mark]) {
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NotAllowed",
      String(result)
    );
  }
  assert.equal(h.tabs.count, 0);
});
