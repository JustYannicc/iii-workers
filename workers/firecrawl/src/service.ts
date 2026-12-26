// How Firecrawl is reached and how a key is put on a request: everything connect needs to offer
// "Link Firecrawl key". Connect's README explains each field.
import { defineService } from "connect/service";

export const service = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://api.firecrawl.dev",
    // The team's remaining credits: a read that spends none.
    // https://docs.firecrawl.dev/api-reference/endpoint/credit-usage
    check: { path: "/v2/team/credit-usage" },
    key_check: { paths: ["/v2/team/credit-usage"] },
    // What that read says of the balance. The plan's credits are no cap: a team can hold more, bought
    // or given, and the end of the period is not said to renew them.
    limits: {
      answers: [
        {
          included: "/data/planCredits",
          name: "credits",
          path: "/v2/team/credit-usage",
          period_end: "/data/billingPeriodEnd",
          remaining: "/data/remainingCredits",
          unit: "credits",
        },
      ],
    },
  },
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  // Where a person gets the key, for connect's Connections page.
  connecting: {
    plans_url: "https://www.firecrawl.dev/pricing",
    key_from: {
      how: "In Firecrawl's dashboard, API Keys; copy the key that starts with fc-.",
      url: "https://www.firecrawl.dev/app/api-keys",
    },
  },
  id: "firecrawl",
  vendor_reads: ["firecrawl::search", "firecrawl::map"],
  vendor_sites: ["www.firecrawl.dev/playground"],
  name: "Firecrawl",
});
