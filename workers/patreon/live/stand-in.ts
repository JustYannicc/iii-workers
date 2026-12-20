// A stand-in for connect and for Patreon's identity endpoint, for the live proof of the membership
// event: it registers as `connect` on a scratch engine and answers what the patreon worker asks.
// Never run it against an engine where the real connect runs. Memberships are changed by lines on
// stdin: `add <id>` (a new active membership on tier t1), `tier <id>` (moves it to tier t2),
// `amount <id>` (a new next amount), `end <id>` (former_patron). The answers carry made-up private
// content (a name, an email, amounts, campaigns) that no event may carry. Its answers depend only
// on the lines it was given, so a stand-in started again and given the same lines answers the same.
import { createInterface } from "node:readline";

import { registerWorker } from "iii-sdk";

interface Member {
  id: string;
  status: string;
  tier: string;
  entitled: number;
  willPay: number;
  start: string;
  nextCharge: string;
}

// Fixed dates: the same lines give the same answers in every copy of the stand-in.
const STARTED = "2026-06-01T08:00:00.000+00:00";
const NEXT_CHARGE = "2027-06-01T08:00:00.000+00:00";
const members = new Map<string, Member>();
let looks = 0;

const change = (line: string) => {
  const [verb, id] = line.trim().split(/\s+/u);
  if (id === undefined) {
    return;
  }
  const member = members.get(id) ?? {
    entitled: 500,
    id,
    nextCharge: NEXT_CHARGE,
    start: STARTED,
    status: "active_patron",
    tier: "t1",
    willPay: 500,
  };
  if (verb === "tier") {
    member.tier = "t2";
  }
  if (verb === "amount") {
    member.willPay = 900;
  }
  if (verb === "end") {
    member.status = "former_patron";
    member.entitled = 0;
    member.willPay = 0;
  }
  members.set(id, member);
  console.log(`changed ${verb} ${id}`);
};

createInterface({ input: process.stdin }).on("line", change);

const memberOf = (member: Member, tiers: boolean) => ({
  attributes: {
    campaign_lifetime_support_cents: 6000,
    currently_entitled_amount_cents: member.entitled,
    is_free_trial: false,
    is_gifted: false,
    last_charge_date: member.start,
    last_charge_status: "Paid",
    next_charge_date: member.nextCharge,
    patron_status: member.status,
    pledge_cadence: "1",
    pledge_relationship_start: member.start,
    will_pay_amount_cents: member.willPay,
  },
  id: member.id,
  relationships: {
    campaign: { data: { id: `c-${member.id}`, type: "campaign" } },
    // Patreon names the tiers only when they were asked for.
    currently_entitled_tiers: {
      data: tiers ? [{ id: member.tier, type: "tier" }] : [],
    },
  },
  type: "member",
});

const campaignOf = (member: Member) => ({
  attributes: {
    currency: "USD",
    image_small_url: `https://c10.patreonusercontent.com/c-${member.id}/small.png`,
    is_monthly: true,
    is_nsfw: false,
    name: `Private creator of ${member.id}`,
    url: `https://www.patreon.com/private-creator-${member.id}`,
    vanity: `private-creator-${member.id}`,
  },
  id: `c-${member.id}`,
  type: "campaign",
});

const tierOf = (id: string, cents: number) => ({
  attributes: {
    amount_cents: cents,
    title: `Private tier ${id}`,
    url: `/join/${id}`,
  },
  id,
  type: "tier",
});

const identity = (tiers: boolean) => {
  const all = [...members.values()];
  return {
    data: {
      attributes: { email: "someone@example.com", full_name: "Private Person" },
      id: "u-private-1",
      relationships: {
        memberships: {
          data: all.map(({ id }) => ({ id, type: "member" })),
        },
      },
      type: "user",
    },
    included: [
      ...all.map((member) => memberOf(member, tiers)),
      ...all.map(campaignOf),
      ...(tiers ? [tierOf("t1", 500), tierOf("t2", 900)] : []),
    ],
    links: { self: "https://www.patreon.com/api/oauth2/v2/user/u-private-1" },
  };
};

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const iii = registerWorker(url, { workerName: "connect" });

// Never stand in where a real connect serves: its accounts would be shadowed.
const listed: unknown = await iii.call({
  function_id: "engine::functions::list",
  payload: {},
});
if (JSON.stringify(listed).includes('"connect::request"')) {
  await iii.shutdown();
  throw new Error(
    "connect::request is already served on this engine: run the stand-in on a scratch engine."
  );
}

// oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
iii.registerFunction("connect::services::register", async () => ({}), {
  description: "Stand-in: accepts any service.",
});

iii.registerFunction(
  "connect::accounts::get",
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (input: { account?: string; service: string }) => ({
    account: input.account ?? "work",
    connected_at: "2026-01-01T00:00:00.000Z",
    default: input.account === undefined,
    identity: { id: "u-private-1", name: "someone@example.com" },
    labels: [],
    scopes: [],
    service: input.service,
    services: [input.service],
    sign_in_url: `http://127.0.0.1/connect/start?service=${input.service}`,
    status: "connected",
  }),
  { description: "Stand-in: one connected account, work." }
);

iii.registerFunction(
  "connect::request",
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (input: {
    account?: string;
    path: string;
    query?: Record<string, string>;
  }) => {
    if (input.path !== "/api/oauth2/v2/identity") {
      return {
        account: "work",
        body: { error: "not in the stand-in" },
        content_type: null,
        headers: {},
        labels: [],
        status: 404,
      };
    }
    looks += 1;
    const tiers = (input.query?.include ?? "").includes(
      "currently_entitled_tiers"
    );
    console.log(
      `identity ${looks}: ${members.size} memberships${tiers ? " with tiers" : ""}`
    );
    return {
      account: input.account ?? "work",
      body: identity(tiers),
      content_type: "application/json",
      headers: {},
      labels: [],
      status: 200,
    };
  },
  {
    description: "Stand-in: Patreon's identity with the memberships in memory.",
  }
);
console.log("STANDING IN");
