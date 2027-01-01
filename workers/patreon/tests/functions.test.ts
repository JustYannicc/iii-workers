// The worker's own functions on a test worker with a stand-in for connect: what they ask connect to
// send, and what they make of Patreon's answer. No engine, no connect, no Patreon.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import { withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  listCampaigns,
  listMemberships,
  listPosts,
  NotOffered,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import { description, identity, served } from "./fixtures.ts";

test("memberships come from the identity, with campaign, tier and pledge, nulls left out", async () => {
  const { run, sent } = withConnect(served(), identity(), {
    service: description,
  });
  const result = await run(call(listMemberships, { account: "personal" }));
  assert.equal(sent.length, 1);
  assert.deepEqual(
    { account: sent[0]?.account, method: sent[0]?.method, path: sent[0]?.path },
    { account: "personal", method: "GET", path: "/api/oauth2/v2/identity" }
  );
  assert.equal(
    sent[0]?.query?.include,
    "memberships,memberships.campaign,memberships.currently_entitled_tiers"
  );
  assert.match(sent[0]?.query?.["fields[member]"] ?? "", /patron_status/u);
  assert.match(sent[0]?.query?.["fields[campaign]"] ?? "", /\burl\b/u);
  assert.equal(sent[0]?.query?.["fields[tier]"], "amount_cents,title,url");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.left_out, 0);
  const [active, free, former] = result.success.memberships;
  assert.deepEqual(active, {
    campaign: {
      currency: "USD",
      id: "101",
      image_small_url: "https://c10.patreonusercontent.com/101/small.png",
      name: "Alpha",
      url: "https://www.patreon.com/alpha",
      vanity: "alpha",
    },
    campaign_lifetime_support_cents: 6000,
    currently_entitled_amount_cents: 500,
    id: "m-active",
    is_free_trial: false,
    is_gifted: false,
    last_charge_date: "2026-12-01T08:00:00.000+00:00",
    last_charge_status: "Paid",
    next_charge_date: "2027-01-01T08:00:00.000+00:00",
    patron_status: "active_patron",
    pledge_cadence: 1,
    pledge_relationship_start: "2025-12-01T08:00:00.000+00:00",
    tiers: [
      {
        amount_cents: 500,
        id: "t1",
        title: "Supporter",
        url: "/join/alpha/t1",
      },
    ],
    will_pay_amount_cents: 500,
  });
  assert.equal(free?.patron_status, null);
  assert.deepEqual(free?.tiers, []);
  assert.equal(former?.patron_status, "former_patron");
});

test("memberships filter by status", async () => {
  const { run } = withConnect(served(), identity(), { service: description });
  const result = await run(
    call(listMemberships, { status: ["active_patron", "declined_patron"] })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.left_out, 0);
  assert.deepEqual(
    result.success.memberships.map(({ id }) => id),
    ["m-active"]
  );
});

test("memberships count missing details before filtering by status", async () => {
  const { body, status } = identity();
  const included = body.included.filter(({ id }) => id !== "m-free");
  const { run } = withConnect(
    served(),
    { body: { ...body, included }, status },
    {
      service: description,
    }
  );
  const result = await run(
    call(listMemberships, { status: ["declined_patron"] })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { left_out: 1, memberships: [] });
});

test("an empty memberships list establishes there are no campaigns either", async () => {
  const { body, status } = identity();
  const data = { ...body.data, relationships: { memberships: { data: [] } } };
  const { run } = withConnect(
    served(),
    { body: { data }, status },
    {
      service: description,
    }
  );
  const result = await run(call(listMemberships, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { left_out: 0, memberships: [] });
  const campaigns = await run(call(listCampaigns, {}));
  assert.ok(campaigns._tag === "Success");
  assert.deepEqual(campaigns.success, { campaigns: [], left_out: 0 });
});

test("members sent along without the list itself still answer", async () => {
  const { body, status } = identity();
  const data = { ...body.data, relationships: { memberships: {} } };
  const { run } = withConnect(
    served(),
    { body: { ...body, data }, status },
    { service: description }
  );
  const result = await run(call(listMemberships, {}));
  assert.ok(result._tag === "Success");
  assert.ok(result.success.memberships.length > 0);
});

for (const [what, relationships] of [
  ["missing", {}],
  ["null", { memberships: { data: null } }],
  ["links-only", { memberships: {} }],
] as const) {
  test(`memberships refuse a ${what} list`, async () => {
    const { body, status } = identity();
    const data = { ...body.data, relationships };
    const { run } = withConnect(
      served(),
      { body: { data }, status },
      {
        service: description,
      }
    );
    const result = await run(call(listMemberships, {}));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
    );
  });
}

test("campaigns are the creators' campaigns in full, asked for without tiers", async () => {
  const { run, sent } = withConnect(served(), identity(false), {
    service: description,
  });
  const result = await run(call(listCampaigns, {}));
  assert.equal(sent[0]?.query?.include, "memberships,memberships.campaign");
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.campaigns.map(({ name }) => name),
    ["Alpha", "Bravo", "Charlie"]
  );
  assert.equal(result.success.left_out, 0);
  const [alpha] = result.success.campaigns;
  assert.equal(alpha?.has_rss, true);
  assert.equal(alpha?.rss_feed_title, "Alpha Audio");
  assert.equal(alpha?.summary, "<p>Hello</p>");
  assert.equal(alpha?.image_url, undefined);
});

test("campaigns sent without the memberships list still count, once per campaign id", async () => {
  const { body, status } = identity(false);
  const absent = { id: "104", type: "campaign" };
  const included = [
    ...body.included.filter(({ type }) => type === "campaign"),
    absent,
    absent,
    { attributes: { url: "" }, id: "105", type: "campaign" },
    { attributes: { url: "" }, id: "101", type: "campaign" },
  ];
  const data = { ...body.data, relationships: {} };
  const { run } = withConnect(
    served(),
    { body: { data, included }, status },
    {
      service: description,
    }
  );
  const result = await run(call(listCampaigns, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.campaigns.map(({ id }) => id),
    ["101", "102", "103"]
  );
  assert.equal(result.success.left_out, 2);
});

test("campaigns all missing their addresses are counted even with no pages to show", async () => {
  const { body, status } = identity(false);
  const included = body.included.map((resource) =>
    resource.type === "campaign" ? { ...resource, attributes: {} } : resource
  );
  const { run } = withConnect(
    served(),
    { body: { ...body, included }, status },
    {
      service: description,
    }
  );
  const result = await run(call(listCampaigns, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { campaigns: [], left_out: 3 });
});

const { body: identityBody } = identity(false);
for (const [what, body] of [
  [
    "missing memberships",
    { data: { ...identityBody.data, relationships: {} }, included: [] },
  ],
  [
    "a null list",
    {
      data: {
        ...identityBody.data,
        relationships: { memberships: { data: null } },
      },
    },
  ],
] as const) {
  test(`campaigns refuse an empty answer with ${what}`, async () => {
    const { run } = withConnect(
      served(),
      { body, status: 200 },
      {
        service: description,
      }
    );
    const result = await run(call(listCampaigns, {}));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
    );
  });
}

const members = identityBody.included.filter(({ type }) => type === "member");
for (const [what, included, leftOut] of [
  ["memberships named and not sent", [], 3],
  ["members whose campaigns were not sent", members, 3],
  [
    "members of one campaign and one that names none",
    members.map((member, index) => ({
      ...member,
      relationships:
        index === 0
          ? {}
          : { campaign: { data: { id: "101", type: "campaign" } } },
    })),
    2,
  ],
] as const) {
  test(`campaigns count ${what}`, async () => {
    const { run } = withConnect(
      served(),
      { body: { ...identityBody, included }, status: 200 },
      { service: description }
    );
    const result = await run(call(listCampaigns, {}));
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, { campaigns: [], left_out: leftOut });
  });
}

test("a campaign named and not sent is counted beside the others", async () => {
  const included = identityBody.included.filter(
    ({ id, type }) => type !== "campaign" || id !== "102"
  );
  const { run } = withConnect(
    served(),
    { body: { ...identityBody, included }, status: 200 },
    { service: description }
  );
  const result = await run(call(listCampaigns, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.campaigns.map(({ id }) => id),
    ["101", "103"]
  );
  assert.equal(result.success.left_out, 1);
});

test("a sign-in that ended reaches the caller with the link to sign in again", async () => {
  const { run } = withConnect(
    served(),
    new SignInRequired({
      account: "work",
      reason: "Patreon refused the sign-in.",
      service: "patreon",
      sign_in_url: "http://127.0.0.1:3111/connect/start?service=patreon",
    }),
    { service: description }
  );
  const result = await run(call(listMemberships, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(
    result.failure.sign_in_url,
    "http://127.0.0.1:3111/connect/start?service=patreon"
  );
});

test("posts refuse with NotOffered naming the web sessions route, and send nothing", async () => {
  const { run, sent } = withConnect(served(), identity(), {
    service: description,
  });
  const result = await run(call(listPosts, { campaign_id: "101" }));
  assert.equal(sent.length, 0);
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.equal(result.failure.service, "patreon");
  assert.match(result.failure.route, /signed-in web sessions route/u);
  assert.match(result.failure.reason, /only to the campaign's owner/u);
});

test("a membership whose campaign Patreon left out is left out, not the whole answer", async () => {
  const answer = identity();
  const { run } = withConnect(
    served(),
    {
      ...answer,
      body: {
        ...answer.body,
        included: answer.body.included.filter((each) => each.id !== "103"),
      },
    },
    { service: description }
  );
  const result = await run(call(listMemberships, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.left_out, 1);
  assert.deepEqual(
    result.success.memberships.map(({ id }) => id),
    ["m-active", "m-free"]
  );
});

test("a campaign Patreon gives without an address is left out with its memberships", async () => {
  const answer = identity();
  const { run } = withConnect(
    served(),
    {
      ...answer,
      body: {
        ...answer.body,
        included: answer.body.included.map((each) =>
          each.id === "103" && each.type === "campaign"
            ? { ...each, attributes: { ...each.attributes, url: null } }
            : each
        ),
      },
    },
    { service: description }
  );
  const memberships = await run(call(listMemberships, {}));
  assert.ok(memberships._tag === "Success");
  assert.equal(memberships.success.left_out, 1);
  assert.deepEqual(
    memberships.success.memberships.map(({ id }) => id),
    ["m-active", "m-free"]
  );
  const campaigns = await run(call(listCampaigns, {}));
  assert.ok(campaigns._tag === "Success");
  assert.equal(campaigns.success.campaigns.length, 2);
  assert.equal(campaigns.success.left_out, 1);
});
