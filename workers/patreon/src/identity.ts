// Everything this worker reads comes from one request: the person's identity with their
// memberships, each membership's campaign and, when asked, its tiers (GET /api/oauth2/v2/identity).
// API v2 answers in JSON:API: the memberships, campaigns and tiers sit side by side under
// `included`, joined by id through `relationships`.
import { UnexpectedAnswer } from "connect/service";
import { Duration, Effect, Option, Schema, Struct } from "effect";
import { EvlogLogger } from "iii-effect";

import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { CAMPAIGN_SUMMARY } from "./shapes.ts";
import type { Campaign, Membership, Tier } from "./shapes.ts";

const Ref = Schema.Struct({ id: Schema.String, type: Schema.String });
const Relationships = Schema.Record(
  Schema.String,
  Schema.Struct({
    data: Schema.optionalKey(
      Schema.NullOr(Schema.Union([Ref, Schema.Array(Ref)]))
    ),
  })
);
const Resource = Schema.Struct({
  attributes: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  id: Schema.String,
  relationships: Schema.optionalKey(Relationships),
  type: Schema.String,
});
type JsonResource = typeof Resource.Type;
const IdentityDocument = Schema.Struct({
  data: Resource,
  included: Schema.optionalKey(Schema.Array(Resource)),
});

// Patreon writes null for an attribute it has no value for; the contracts leave it out instead,
// so nulls are dropped before the attributes are decoded.
const maybe = <S extends Schema.Top>(schema: S) => Schema.optionalKey(schema);

const CampaignAttributes = Schema.Struct({
  creation_name: maybe(Schema.String),
  currency: maybe(Schema.String),
  has_rss: maybe(Schema.Boolean),
  image_small_url: maybe(Schema.String),
  image_url: maybe(Schema.String),
  is_monthly: maybe(Schema.Boolean),
  is_nsfw: maybe(Schema.Boolean),
  name: maybe(Schema.String),
  one_liner: maybe(Schema.String),
  patron_count: maybe(Schema.Int),
  pledge_url: maybe(Schema.String),
  published_at: maybe(Schema.String),
  rss_feed_title: maybe(Schema.String),
  summary: maybe(Schema.String),
  url: maybe(Schema.String),
  vanity: maybe(Schema.String),
});

const MemberAttributes = Schema.Struct({
  campaign_lifetime_support_cents: maybe(Schema.Int),
  currently_entitled_amount_cents: maybe(Schema.Int),
  is_free_trial: maybe(Schema.Boolean),
  is_gifted: maybe(Schema.Boolean),
  last_charge_date: maybe(Schema.String),
  last_charge_status: maybe(Schema.String),
  next_charge_date: maybe(Schema.String),
  patron_status: maybe(Schema.String),
  // Documented as a string holding a number of months; read either way.
  pledge_cadence: maybe(
    Schema.Union([Schema.Int, Schema.NumberFromString.check(Schema.isInt())])
  ),
  pledge_relationship_start: maybe(Schema.String),
  will_pay_amount_cents: maybe(Schema.Int),
});

const TierAttributes = Schema.Struct({
  amount_cents: maybe(Schema.Int),
  title: maybe(Schema.String),
  url: maybe(Schema.String),
});

const FIELDS = {
  campaign: Object.keys(CampaignAttributes.fields).join(","),
  member: Object.keys(MemberAttributes.fields).join(","),
  tier: Object.keys(TierAttributes.fields).join(","),
};

const unexpected = (reason: string) =>
  new UnexpectedAnswer({ reason, service: service.service.name });

const attributesOf = <A>(
  schema: Schema.Codec<A, unknown>,
  resource: JsonResource
) =>
  Schema.decodeUnknownEffect(schema)(
    Object.fromEntries(
      Object.entries(resource.attributes ?? {}).filter(
        ([, value]) => value !== null
      )
    )
  ).pipe(
    Effect.mapError((issue) =>
      unexpected(`${resource.type} ${resource.id}: ${issue.message}`)
    )
  );

const refsOf = (resource: JsonResource, relationship: string) => {
  const data = resource.relationships?.[relationship]?.data;
  if (data === undefined || data === null) {
    return [];
  }
  return "id" in data ? [data] : data;
};

/**
 * A campaign as the contracts have it, or none when Patreon gave it without an address (a creator
 * who left, say): there is nothing to open it by. A missing name is left empty.
 */
const campaignOf = (resource: JsonResource) =>
  Effect.map(
    attributesOf(CampaignAttributes, resource),
    ({ name, url, ...rest }) =>
      url === undefined || url === ""
        ? Option.none<Campaign>()
        : Option.some({
            ...rest,
            id: resource.id,
            name: name ?? "",
            url,
          } satisfies Campaign)
  );

const tierOf = (resource: JsonResource) =>
  Effect.map(
    attributesOf(TierAttributes, resource),
    ({ title, ...rest }) =>
      ({ ...rest, id: resource.id, title: title ?? "" }) satisfies Tier
  );

/** What became of the tiers, for the wide event. */
const tierAnswer = (wanted: boolean, given: boolean) => {
  if (!wanted) {
    return "off";
  }
  return given ? "asked" : "dropped";
};

/** What one reading of the identity gave. */
export interface Identity {
  /** Every campaign the person is or was a member of, in full. */
  readonly campaigns: readonly Campaign[];
  /**
   * How many campaigns may be missing from `campaigns`: each one named or included without an address, once,
   * and one for every membership that came without naming its campaign.
   */
  readonly campaignsLeftOut: number;
  readonly memberships: readonly Membership[];
  /** Whether the answer had the memberships relationship at all; without it, they were not read. */
  readonly listed: boolean;
  /** The ids of memberships Patreon listed but this reading left out: no campaign to name them by, or missing from the answer. */
  readonly skipped: readonly string[];
}

const ask = (account: string | undefined, tiers: boolean) =>
  service
    .send({
      account,
      method: "GET",
      path: "/api/oauth2/v2/identity",
      query: {
        "fields[campaign]": FIELDS.campaign,
        "fields[member]": FIELDS.member,
        "fields[tier]": tiers ? FIELDS.tier : undefined,
        include: tiers
          ? "memberships,memberships.campaign,memberships.currently_entitled_tiers"
          : "memberships,memberships.campaign",
      },
    })
    .pipe(service.as(IdentityDocument));

/**
 * A failure worth asking again without tiers: Patreon timing out on a large account, with a 5xx
 * of its own or by connect giving up on it, or an answer too large to hand on.
 */
const slow = (failure: typeof service.Failure.Type) =>
  failure._tag === "ServiceUnavailable" ||
  failure._tag === "AnswerTooLarge" ||
  (failure._tag === "ServiceRefused" && failure.status >= 500);

/**
 * The person's memberships and their campaigns, as one account sees them. Tiers are asked for
 * when the setting says so, unless `tiers: false` says the caller has no use for them.
 */
export const readIdentity = (
  account: string | undefined,
  options: { readonly tiers?: false } = {}
) =>
  Effect.gen(function* reading() {
    const log = yield* EvlogLogger;
    const { tiers_seconds, tiers: tiersOn } = yield* settings.get;
    const wanted = options.tiers !== false && tiersOn;
    // With tiers, for at most tiers_seconds: a slow or failed answer is asked again without them,
    // well inside the watching layer's wait for a service.
    const tiered = wanted
      ? yield* ask(account, true).pipe(
          Effect.timeoutOption(Duration.seconds(tiers_seconds)),
          Effect.catchIf(slow, () => Effect.succeedNone)
        )
      : Option.none();
    const tiers = Option.isSome(tiered);
    const document = Option.isSome(tiered)
      ? tiered.value
      : yield* ask(account, false);
    const included = document.included ?? [];
    const byKey = new Map(
      included.map((each) => [`${each.type}:${each.id}`, each])
    );
    const campaignIds = new Set<string>();
    const campaigns = new Map<string, Campaign>();
    for (const resource of included) {
      if (resource.type === "campaign") {
        campaignIds.add(resource.id);
        const campaign = yield* campaignOf(resource);
        if (Option.isSome(campaign)) {
          campaigns.set(resource.id, campaign.value);
        }
      }
    }
    // The identity names its memberships in order; fall back to every member included. One it
    // names that is missing from what was included is skipped, as one without a campaign is.
    const skipped: string[] = [];
    const named = refsOf(document.data, "memberships").flatMap(
      ({ id, type }) => {
        const found = byKey.get(`${type}:${id}`);
        if (found === undefined) {
          skipped.push(id);
          return [];
        }
        return [found];
      }
    );
    const members =
      named.length > 0 || skipped.length > 0
        ? named
        : included.filter(({ type }) => type === "member");
    const memberships: Membership[] = [];
    let unnamedCampaigns = skipped.length;
    // A membership whose campaign Patreon did not include, or gave without an address (a creator
    // who left, say), has nothing to open it by: it is counted on the wide event and left out.
    for (const member of members) {
      const attributes = yield* attributesOf(MemberAttributes, member);
      const [campaignRef] = refsOf(member, "campaign");
      if (campaignRef === undefined) {
        unnamedCampaigns += 1;
      } else {
        campaignIds.add(campaignRef.id);
      }
      const campaign =
        campaignRef === undefined ? undefined : campaigns.get(campaignRef.id);
      if (campaign === undefined) {
        skipped.push(member.id);
        continue;
      }
      const tierList: Tier[] = [];
      for (const ref of refsOf(member, "currently_entitled_tiers")) {
        const tier = byKey.get(`tier:${ref.id}`);
        if (tier !== undefined) {
          tierList.push(yield* tierOf(tier));
        }
      }
      memberships.push({
        ...attributes,
        campaign: Struct.pick(campaign, CAMPAIGN_SUMMARY),
        id: member.id,
        patron_status: attributes.patron_status ?? null,
        ...(tiers ? { tiers: tierList } : {}),
      });
    }
    log.set({
      memberships: {
        count: memberships.length,
        tiers: tierAnswer(wanted, tiers),
        unnamed: skipped.length,
      },
    });
    return {
      campaigns: [...campaigns.values()],
      campaignsLeftOut: campaignIds.size - campaigns.size + unnamedCampaigns,
      // A list, even an empty one: a relationship without data (links only, or null) is unread.
      listed: Array.isArray(document.data.relationships?.memberships?.data),
      memberships,
      skipped,
    } satisfies Identity;
  });
