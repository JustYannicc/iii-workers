// What a change leaves out stays, where Zendesk may take it for none, and what a new list takes the
// place of is said to go and read again.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiWrite,
  describeUpdateOAuthClient,
  describeUpdateTicket,
  previewMacro,
  updateApiToken,
  updateOAuthClient,
  updateTicket,
} from "../src/contracts.ts";
import { allowed, linesOf } from "./gate.ts";
import { answering, ok, rawTicket, success } from "./harness.ts";
import { RESTRICTION, world } from "./there.ts";

type Json = typeof Schema.Json.Type;
const has = world();

/** A change of a view or a macro, with who may use it as `there` says. */
const changed = async (
  thing: "macro" | "view",
  there: Readonly<Record<string, Json>>
) => {
  const id = thing === "view" ? 50 : 3;
  const ran = await allowed(
    apiWrite,
    {
      fields: { title: "Mine" },
      method: "PUT",
      now: { [thing]: "Support" },
      path: `/api/v2/${thing}s/${id}`,
    },
    (sent) =>
      sent.method === "GET"
        ? ok({ [thing]: { id, title: "Support", ...there } })
        : ok({ [thing]: { id } })
  );
  return { body: ran.changes[0]?.body, failure: ran.failure };
};

test("a view or a macro with a new title stays with whom it was for", async () => {
  const mine = { id: 901, type: "User" };
  for (const [thing, restriction] of [
    ["view", RESTRICTION],
    ["view", mine],
    ["macro", RESTRICTION],
    ["macro", mine],
  ] as const) {
    assert.deepEqual(
      // oxlint-disable-next-line no-await-in-loop -- the gate holds one approval at a time.
      await changed(thing, { restriction }),
      {
        body: { [thing]: { restriction, title: "Mine" } },
        failure: undefined,
      }
    );
  }
});

test("one for everybody is sent without a restriction, and one Zendesk does not say changes nothing", async () => {
  const forAll = { body: { view: { title: "Mine" } }, failure: undefined };
  assert.deepEqual(await changed("view", { restriction: null }), forAll);
  assert.deepEqual(await changed("view", { restriction: {} }), forAll);
  assert.deepEqual(await changed("view", {}), {
    body: undefined,
    failure: "not_found",
  });
});

const URI = "https://old.example.com/back";
const OTHER = "https://connect.example.com/back";
const NEW = "https://new.example.com/back";
const client = { id: 9, name_now: "Support" };

test("a renamed client keeps its addresses, its limit on scopes and that its tokens expire", async () => {
  const ran = await allowed(
    updateOAuthClient,
    { ...client, name: "Agents" },
    () =>
      ok({
        client: {
          company: null,
          description: "Ours",
          enforce_token_expiration: true,
          id: 9,
          identifier: "agents",
          name: "Support",
          redirect_uri: [URI, OTHER],
          scope: "tickets:read",
        },
      })
  );
  assert.equal(ran.failure, undefined, ran.said);
  assert.deepEqual(ran.changes[0]?.body, {
    client: {
      description: "Ours",
      enforce_token_expiration: true,
      name: "Agents",
      redirect_uri: [URI, OTHER],
      scope: "tickets:read",
    },
  });
});

test("the line of new addresses names those that go, and says how many stay", async () => {
  const now = { ...client, redirect_uris_now: [URI, OTHER] };
  const lines = await linesOf(describeUpdateOAuthClient, [
    { ...now, redirect_uris: [NEW, OTHER] },
    { ...now, redirect_uris: [URI, OTHER, NEW] },
    { ...now, redirect_uris: [OTHER] },
    { ...now, redirect_uris: [] },
    { ...now, redirect_uris: [OTHER, URI] },
  ]);
  for (const [at, told] of [
    `: send sign-ins to "${NEW}", NO LONGER to "${URI}", where they then fail, the other address stays. As`,
    `: send sign-ins to "${NEW}", the other 2 stay. As`,
    `: NO LONGER to "${URI}", where they then fail, the other address stays. As`,
    `: NO LONGER to "${URI}", "${OTHER}", where they then fail. As`,
    "This will be refused: redirect_uris holds just",
  ].entries()) {
    assert.ok((lines[at] ?? "").includes(told), lines[at]);
  }
});

test("a renamed API token stays on or off as it was", async () => {
  const ran = await allowed(
    updateApiToken,
    { description: "Else", description_now: "Support", id: 4 },
    (sent) =>
      sent.method === "GET"
        ? has(sent)
        : ok({ api_token: { active: true, description: "Else", id: 4 } })
  );
  assert.equal(ran.failure, undefined, ran.said);
  assert.deepEqual(ran.changes[0]?.body, {
    api_token: { active: true, description: "Else" },
  });
});

const ticket = {
  id: 7,
  requester_now: "ada@example.com",
  subject_now: "Printer jam",
};
const FIELD = { id: 88, title: "Support" };

/** A change of the field of a ticket on which the field is as `there` says. */
const setting = async (
  there: readonly { readonly id: number; readonly value: Json }[],
  field: { readonly value: string[] | null; readonly value_now?: string[] }
) => {
  const ran = await allowed(
    updateTicket,
    { ...ticket, custom_fields: [{ ...FIELD, ...field }] },
    (sent) => {
      if (sent.method !== "GET") {
        return ok({ ticket: rawTicket(7) });
      }
      return sent.path === "/api/v2/tickets/7.json"
        ? ok({ ticket: rawTicket(7, "acme", { custom_fields: there }) })
        : has(sent);
    }
  );
  return ran.failure ?? "changed";
};
const holds = (value: Json) => [{ id: 88, value }];

test("a field of several options is set only while it holds the ones the person read", async () => {
  const value = ["gold"];
  const both = holds(["blue", "red"]);
  assert.equal(
    await setting(both, { value, value_now: ["red", "blue"] }),
    "changed"
  );
  assert.equal(await setting(both, { value }), "reads_otherwise");
  assert.equal(await setting(both, { value: null }), "reads_otherwise");
  assert.equal(
    await setting(both, { value, value_now: ["blue"] }),
    "reads_otherwise"
  );
  assert.equal(await setting(holds(null), { value }), "changed");
  assert.equal(await setting(holds([]), { value }), "changed");
  // What is there cannot be read, or Zendesk does not say it.
  assert.equal(await setting(holds([4]), { value }), "not_found");
  assert.equal(await setting([], { value }), "not_found");
});

test("the line says which options a new list adds and takes off", async () => {
  const now = { ...FIELD, value_now: ["blue", "red"] };
  const lines = await linesOf(
    describeUpdateTicket,
    [["red", "gold"], null, "gold", ["red", "blue"]].map((value) => ({
      ...ticket,
      custom_fields: [{ ...now, value }],
    }))
  );
  for (const [at, told] of [
    '"Support" (88) add "gold", take off "blue". They',
    '"Support" (88) take off "blue", "red". They',
    '"Support" (88) "gold" in place of "blue", "red". They',
    '"Support" (88) as it is. They',
  ].entries()) {
    assert.ok((lines[at] ?? "").includes(told), lines[at]);
  }
});

test("a macro's preview says whom and which options its lists take off", async () => {
  const before = {
    custom_fields: holds(["blue", "red"]),
    email_cc_ids: [42],
  };
  const { run } = answering((sent) => {
    if (sent.path === "/api/v2/tickets/7.json") {
      return ok({ ticket: rawTicket(7, "acme", before) });
    }
    return sent.path === "/api/v2/tickets/7/macros/3/apply.json"
      ? ok({
          result: {
            ticket: {
              ...rawTicket(7, "acme", before),
              custom_fields: holds(["red", "gold"]),
              email_cc_ids: [77],
            },
          },
        })
      : has(sent);
  });
  const { changes } = success(
    await run(call(previewMacro, { id: 3, ticket_id: 7 }))
  );
  assert.deepEqual(changes.toSorted(), [
    '"Support" (88) add "gold", take off "blue"',
    'copied in "agent77@example.com" and no longer "agent42@example.com"',
  ]);
});
