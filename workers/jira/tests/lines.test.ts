// What the person asked about a call reads: every field of every function that asks shows in its
// line, and nothing a function does not take gets past it.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { unshownFields } from "atlassian/testing";
import { Schema } from "effect";
import { toldOtherwise } from "person-approval/testing";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import { byHand, examples, joined } from "./examples.ts";

test("every field a generated function takes shows in the line the person reads", () => {
  assert.deepEqual(unshownFields(functions, examples), []);
});

test("every field a function written by hand takes shows in the line too", () => {
  const all = Object.entries(BY_HAND);
  assert.deepEqual(
    unshownFields(
      {
        contracts: all.map(([, { asked }]) => asked.contract),
        lineOf: (id: string, given: Given) =>
          all.find(([key]) => id === `jira::${key}`)?.[1].asked.shown(given),
        marks: Object.fromEntries(all.map(([key, { mark }]) => [key, mark])),
      },
      byHand
    ),
    []
  );
});

const isGiven = Schema.is(Schema.Record(Schema.String, Schema.Json));
/** The line of one of the examples with something else in it. */
const lineWith = (
  key: "api::register-dynamic-webhooks" | "api::update-project-email",
  changed: Readonly<Record<string, Given>>
) => {
  const call: Given = examples[key].call;
  const parts = Object.entries(changed).map(([part, fields]) => {
    const now = call[part];
    return [part, joined(isGiven(now) ? now : {}, fields)] as const;
  });
  return (
    functions.lineOf(`jira::${key}`, joined(call, Object.fromEntries(parts))) ??
    ""
  );
};
/** Fields that say where a link leads, by the function that sets it. */
const LINKS = [
  ["api::create-or-update-remote-issue-link", { object: { title: "Plan" } }],
  ["api::update-remote-issue-link", { object: { title: "Plan" } }],
  ["api::create-related-work", {}],
  ["api::update-related-work", {}],
  ["api::create-project", {}],
  ["api::update-project", {}],
] as const;
const [project] = examples["api::create-project"];
/** An example of each: the first where there are several, and one of its own where none has a link. */
const exampleOf = (key: (typeof LINKS)[number][0]): Given => {
  if (key === "api::create-project") {
    return project?.call ?? {};
  }
  return key === "api::update-project"
    ? { names: { project: "Website" }, projectIdOrKey: "WEB" }
    : examples[key].call;
};

test.each(LINKS)("%s says what is odd about its link", (key, body) => {
  const url = "https://ex\u0430mple.com/h";
  const call = exampleOf(key);
  const now = call.body;
  const line = functions.lineOf(
    `jira::${key}`,
    joined(call, {
      body: joined(
        isGiven(now) ? now : {},
        "object" in body ? { object: { ...body.object, url } } : { url }
      ),
    })
  );
  assert.match(
    line ?? "",
    /"https:\/\/ex\u0430mple\.com\/h" \(CYRILLIC \u0430\)/u
  );
});

test.each(["api::refresh-webhooks", "api::delete-webhook-by-id"] as const)(
  "%s says what is odd about where a webhook sends, and which events",
  (key) => {
    const { call } = examples[key];
    const to = (url: string) =>
      functions.lineOf(
        `jira::${key}`,
        joined(call, { names: { webhooks: [`${url} (comment_created)`] } })
      ) ?? "";
    assert.match(
      to("https://example.com/h"),
      / to "https:\/\/example\.com\/h": "comment_created" \(id /u
    );
    assert.match(
      to("https://ex\u0430mple.com/h"),
      / to "https:\/\/ex\u0430mple\.com\/h" \(CYRILLIC \u0430\): "comment_created" \(id /u
    );
  }
);

const webhookTo = (url: string) =>
  lineWith("api::register-dynamic-webhooks", { body: { url } });
/** Whether a webhook to that host may be asked for, by how long its path is. */
const askedTo = (host: string) =>
  Array.from(
    { length: 240 },
    (_, length) =>
      !webhookTo(`https://${host}/${"h".repeat(length)}`).includes("refused")
  );

test("where Jira's events and a project's answers go is said with what is odd about it", () => {
  assert.match(
    webhookTo("https://ex\u0430mple.com/h"),
    /the outside address "https:\/\/ex\u0430mple\.com\/h" \(CYRILLIC \u0430\)/u
  );
  assert.match(
    lineWith("api::update-project-email", {
      body: { emailAddress: "bo@ex\u0430mple.com" },
      names: { now: "ada@ex\u00E4mple.com" },
    }),
    / from "bo@ex\u0430mple\.com" \(CYRILLIC \u0430\) instead of "ada@ex\u00E4mple\.com" \(with \u00E4\);/u
  );
  assert.match(
    lineWith("api::update-project-email", { body: { emailAddress: "" } }),
    / from Jira's default address instead of "jira@example\.com";/u
  );
});

test("a letter such as \u00FC refuses no webhook a plain one would not", () => {
  const plain = askedTo("example.com");
  assert.deepEqual(askedTo("ex\u00E4mple.com"), plain);
  assert.equal(plain.includes(false), true);
});

test("a letter such as \u00FC refuses no web link a plain one would not, also beside a title that gets longer when it is cut", () => {
  const key = "api::create-or-update-remote-issue-link";
  const { call } = examples[key];
  const asked = (host: string) =>
    Array.from({ length: 160 }, (_, length) => {
      const url = `https://${host}/${"h".repeat(length)}`;
      const object = { summary: "word word", title: "word word", url };
      const line = functions.lineOf(
        `jira::${key}`,
        joined(call, { body: { object } })
      );
      return line?.includes("refused") === false;
    });
  const plain = asked("example.com");
  assert.equal(plain.includes(false) && plain.includes(true), true);
  assert.deepEqual(asked("ex\u00E4mple.com"), plain);
  // check-public: allow-next-line example.com with an umlaut, nobody's host
  assert.deepEqual(asked("xn--exmple-cua.com"), plain);
});

/**
 * Functions whose line is not held to a field nobody takes inside another one yet. The list only shrinks: one
 * that is held comes off.
 */
const NOT_HELD_WITHIN = ["jira::comments::update", "jira::issues::update"];
const asGiven = Schema.decodeUnknownSync(Schema.JsonObject);

test("a call is said to be refused whatever the person says exactly when its function refuses it", async () => {
  const generated = functions.contracts.flatMap((contract) => {
    const [key, found] =
      Object.entries(examples).find(([name]) =>
        contract.id.endsWith(`::${name}`)
      ) ?? [];
    const describe = functions.lines.find(
      ({ id }) => id === `${contract.id}::describe`
    );
    return key === undefined || describe === undefined
      ? []
      : [
          {
            calls: [found ?? []].flat().map(({ call }) => call),
            contract,
            describe,
            lines: (calls: readonly Schema.Json[]) =>
              calls.map(
                (given) => functions.lineOf(contract.id, asGiven(given)) ?? ""
              ),
          },
        ];
  });
  const written = Object.entries(BY_HAND).map(([key, { asked }]) => ({
    calls: Object.entries(byHand)
      .filter(([name]) => name === key)
      .flatMap(([, found]) => [found].flat().map(({ call }) => call)),
    contract: asked.contract,
    describe: asked.line,
    lines: (calls: readonly Schema.Json[]) =>
      calls.map((given) => asked.shown(asGiven(given))),
  }));
  assert.equal(generated.length, Object.keys(examples).length);
  const problems = await Promise.all(
    [...generated, ...written].map(async (one) => ({
      id: one.contract.id,
      problems: await toldOtherwise(one),
    }))
  );
  const wrong = problems.filter((one) => one.problems.length > 0);
  assert.deepEqual(wrong.map(({ id }) => id).toSorted(), NOT_HELD_WITHIN);
  assert.ok(
    wrong
      .flatMap((one) => one.problems)
      .every((problem) =>
        problem.includes("takes a call the person reads is refused")
      )
  );
});
