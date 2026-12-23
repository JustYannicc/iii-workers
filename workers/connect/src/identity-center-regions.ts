// The regions IAM Identity Center can live in, as AWS names them. The page offers them where a
// service's sign-in asks for one (site_region in connect::services::list, an Identity Center
// sign-in alone), so the list travels with the page and not in every answer of the list. One AWS
// adds later is typed instead: connect checks its form, not this list.
// https://docs.aws.amazon.com/singlesignon/latest/userguide/regions.html
const REGIONS = {
  "af-south-1": "Cape Town",
  "ap-east-1": "Hong Kong",
  "ap-east-2": "Taipei",
  "ap-northeast-1": "Tokyo",
  "ap-northeast-2": "Seoul",
  "ap-northeast-3": "Osaka",
  "ap-south-1": "Mumbai",
  "ap-south-2": "Hyderabad",
  "ap-southeast-1": "Singapore",
  "ap-southeast-2": "Sydney",
  "ap-southeast-3": "Jakarta",
  "ap-southeast-4": "Melbourne",
  "ap-southeast-5": "Malaysia",
  "ap-southeast-6": "New Zealand",
  "ap-southeast-7": "Thailand",
  "ca-central-1": "Canada",
  "ca-west-1": "Calgary",
  "eu-central-1": "Frankfurt",
  "eu-central-2": "Switzerland",
  "eu-north-1": "Stockholm",
  "eu-south-1": "Milan",
  "eu-south-2": "Spain",
  "eu-west-1": "Ireland",
  "eu-west-2": "London",
  "eu-west-3": "Paris",
  "il-central-1": "Tel Aviv",
  "me-central-1": "UAE",
  "me-south-1": "Bahrain",
  "mx-central-1": "Mexico",
  "sa-east-1": "São Paulo",
  "sa-west-1": "Chile",
  "us-east-1": "N. Virginia",
  "us-east-2": "Ohio",
  "us-west-1": "N. California",
  "us-west-2": "Oregon",
} as const;

export const IDENTITY_CENTER_REGIONS: readonly {
  readonly label: string;
  readonly value: string;
}[] = Object.entries(REGIONS)
  .map(([value, place]) => ({ label: `${place} (${value})`, value }))
  .toSorted((a, b) => a.label.localeCompare(b.label));
