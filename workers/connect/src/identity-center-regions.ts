// The regions IAM Identity Center can live in, as AWS names them. The page offers them where a
// service's sign-in asks for one (site_region in connect::services::list, an Identity Center
// sign-in alone), so the list travels with the page and not in every answer of the list. One AWS
// adds later is typed instead: connect checks its form, not this list.
// https://docs.aws.amazon.com/singlesignon/latest/userguide/regions.html
// https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-regions.html

/** Each region's name in AWS's two parts, "Europe (Paris)", the country it is in, and its short names. */
const REGIONS = {
  "af-south-1": ["Africa", "Cape Town", "South Africa"],
  "ap-east-1": ["Asia Pacific", "Hong Kong", "Hong Kong"],
  "ap-east-2": ["Asia Pacific", "Taipei", "Taiwan"],
  "ap-northeast-1": ["Asia Pacific", "Tokyo", "Japan"],
  "ap-northeast-2": ["Asia Pacific", "Seoul", "South Korea", "Korea"],
  "ap-northeast-3": ["Asia Pacific", "Osaka", "Japan"],
  "ap-south-1": ["Asia Pacific", "Mumbai", "India"],
  "ap-south-2": ["Asia Pacific", "Hyderabad", "India"],
  "ap-southeast-1": ["Asia Pacific", "Singapore", "Singapore"],
  "ap-southeast-2": ["Asia Pacific", "Sydney", "Australia"],
  "ap-southeast-3": ["Asia Pacific", "Jakarta", "Indonesia"],
  "ap-southeast-4": ["Asia Pacific", "Melbourne", "Australia"],
  "ap-southeast-5": ["Asia Pacific", "Malaysia", "Malaysia"],
  "ap-southeast-6": ["Asia Pacific", "New Zealand", "New Zealand"],
  "ap-southeast-7": ["Asia Pacific", "Thailand", "Thailand"],
  "ca-central-1": ["Canada", "Central", "Canada"],
  "ca-west-1": ["Canada West", "Calgary", "Canada"],
  "eu-central-1": ["Europe", "Frankfurt", "Germany"],
  "eu-central-2": ["Europe", "Zurich", "Switzerland"],
  "eu-north-1": ["Europe", "Stockholm", "Sweden"],
  "eu-south-1": ["Europe", "Milan", "Italy"],
  "eu-south-2": ["Europe", "Spain", "Spain"],
  "eu-west-1": ["Europe", "Ireland", "Ireland"],
  "eu-west-2": ["Europe", "London", "United Kingdom", "UK"],
  "eu-west-3": ["Europe", "Paris", "France"],
  "il-central-1": ["Israel", "Tel Aviv", "Israel"],
  "me-central-1": ["Middle East", "UAE", "United Arab Emirates"],
  "me-south-1": ["Middle East", "Bahrain", "Bahrain"],
  "mx-central-1": ["Mexico", "Central", "Mexico"],
  "sa-east-1": ["South America", "São Paulo", "Brazil"],
  "sa-west-1": ["South America", "Chile", "Chile"],
  "us-east-1": ["US East", "N. Virginia", "United States of America", "USA"],
  "us-east-2": ["US East", "Ohio", "United States of America", "USA"],
  "us-west-1": ["US West", "N. California", "United States of America", "USA"],
  "us-west-2": ["US West", "Oregon", "United States of America", "USA"],
} as const satisfies Readonly<
  Record<
    string,
    readonly [area: string, place: string, country: string, ...short: string[]]
  >
>;

export const IDENTITY_CENTER_REGIONS: readonly {
  readonly label: string;
  /** What else it is found by: its place alone, its country, and what people call that for short. */
  readonly names: readonly string[];
  readonly value: string;
}[] = Object.entries(REGIONS)
  .map(([value, [area, place, ...country]]) => ({
    label: `${area} (${place}) ${value}`,
    names: [place, ...country],
    value,
  }))
  .toSorted((a, b) => a.label.localeCompare(b.label));
