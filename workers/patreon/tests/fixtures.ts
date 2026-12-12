// Answers in the shape Patreon's API v2 documents for GET /api/oauth2/v2/identity with memberships,
// their campaigns and tiers included (JSON:API), with a few fields the worker drops. Made up.
import type { Answer } from "connect/testing";
import { Layer } from "effect";
import { serve } from "iii-effect";

import { functionsLive } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { watchingLive } from "../src/watching.ts";

export const description = service.service;

const campaign = (
  id: string,
  name: string,
  extra: Record<string, unknown> = {}
) => ({
  attributes: {
    creation_name: `${name} videos`,
    currency: "USD",
    has_rss: false,
    image_small_url: `https://c10.patreonusercontent.com/${id}/small.png`,
    image_url: null,
    is_monthly: true,
    is_nsfw: false,
    name,
    one_liner: null,
    patron_count: 1200,
    pledge_url: `/checkout/${id}`,
    published_at: "2020-01-01T00:00:00.000+00:00",
    rss_feed_title: null,
    summary: "<p>Hello</p>",
    url: `https://www.patreon.com/${name.toLowerCase()}`,
    vanity: name.toLowerCase(),
    ...extra,
  },
  id,
  type: "campaign",
});

const member = (
  id: string,
  campaignId: string,
  attributes: Record<string, unknown>,
  tiers: readonly string[] = []
) => ({
  attributes: {
    campaign_lifetime_support_cents: 0,
    currently_entitled_amount_cents: 0,
    is_free_trial: false,
    is_gifted: false,
    last_charge_date: null,
    last_charge_status: null,
    next_charge_date: null,
    patron_status: null,
    pledge_cadence: null,
    pledge_relationship_start: null,
    will_pay_amount_cents: 0,
    ...attributes,
  },
  id,
  relationships: {
    campaign: { data: { id: campaignId, type: "campaign" } },
    currently_entitled_tiers: {
      data: tiers.map((tier) => ({ id: tier, type: "tier" })),
    },
  },
  type: "member",
});

const members = [
  member(
    "m-active",
    "101",
    {
      campaign_lifetime_support_cents: 6000,
      currently_entitled_amount_cents: 500,
      last_charge_date: "2026-12-01T08:00:00.000+00:00",
      last_charge_status: "Paid",
      next_charge_date: "2027-01-01T08:00:00.000+00:00",
      patron_status: "active_patron",
      pledge_cadence: "1",
      pledge_relationship_start: "2025-12-01T08:00:00.000+00:00",
      will_pay_amount_cents: 500,
    },
    ["t1"]
  ),
  member("m-free", "102", { patron_status: null }),
  member("m-former", "103", {
    campaign_lifetime_support_cents: 300,
    patron_status: "former_patron",
  }),
];

/**
 * The identity with every membership, its campaign and, unless left out, its tiers; `changed`
 * gives some memberships other attributes by id, and `tierChanged` some tiers.
 */
export const identity = (
  tiers = true,
  changed: Readonly<Record<string, Record<string, unknown>>> = {},
  tierChanged: Readonly<Record<string, Record<string, unknown>>> = {}
) =>
  ({
    body: {
      data: {
        attributes: {},
        id: "u1",
        relationships: {
          memberships: {
            data: members.map(({ id }) => ({ id, type: "member" })),
          },
        },
        type: "user",
      },
      included: [
        ...members
          .map((each) => ({
            ...each,
            attributes: { ...each.attributes, ...changed[each.id] },
          }))
          .map((each) =>
            tiers
              ? each
              : {
                  ...each,
                  relationships: { campaign: each.relationships.campaign },
                }
          ),
        campaign("101", "Alpha", {
          has_rss: true,
          rss_feed_title: "Alpha Audio",
        }),
        campaign("102", "Bravo"),
        campaign("103", "Charlie"),
        ...(tiers
          ? [
              {
                attributes: {
                  amount_cents: 500,
                  title: "Supporter",
                  unpublished_at: null,
                  url: "/join/alpha/t1",
                  ...tierChanged.t1,
                },
                id: "t1",
                type: "tier",
              },
            ]
          : []),
      ],
      links: { self: "https://www.patreon.com/api/oauth2/v2/user/u1" },
    },
    status: 200,
  }) satisfies Answer;

type Settings = typeof settings.schema.Type;

/** The settings a test runs with: the defaults, but for what it gives. */
export const settled = (given: Partial<Settings> = {}) =>
  settings.of({
    account: "",
    former_are_subscriptions: false,
    lapse_days: 3,
    max_due: 1000,
    raises_per_look: 25,
    poll_minutes: 0,
    raise_attempts: 5,
    tiers: true,
    tiers_seconds: 8,
    ...given,
  });

/** The worker's functions and its watching operations, with settings as given. */
export const served = (given: Partial<Settings> = {}) =>
  serve(...functionsLive, ...watchingLive).pipe(Layer.provide(settled(given)));
