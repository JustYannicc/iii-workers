// Each service a worker of ours offers, by the id Connect and the worker use, with its name and
// the Simple Icons slug of its own logo. A service with no `icon` is drawn as a monogram: Simple
// Icons has no icon for it (several brands asked it to remove theirs), the icon's own licence keeps
// it out of this package (Anki's is AGPL-3.0-only), the brand's rules keep others from using its
// mark (Apple's), or the product has no mark of its own and another product's would misname it
// (Google Admin under Google's G). A more specific id Connect uses (`luma-api`, `plex-tv`,
// `google-maps-routes`) takes the entry of the longest id here it starts with. `cloudflare` and
// `tailscale` are here for the rows a declaration names them on (Connect's declared `logo`), with no
// worker of ours behind them. `scripts/generate.ts` copies only the icons named here into `icons.ts`.

export interface Service {
  readonly title: string;
  readonly icon?: string;
  /** A monogram's letters when its initials would misname it, as an acronym's would. */
  readonly letters?: string;
}

export const SERVICES = {
  anki: { title: "Anki" },
  "apple-health": { title: "Apple Health" },
  asvz: { title: "ASVZ" },
  atlassian: { icon: "atlassian", title: "Atlassian" },
  audible: { icon: "audible", title: "Audible" },
  aws: { letters: "AWS", title: "AWS" },
  beeper: { title: "Beeper" },
  chatgpt: { title: "ChatGPT" },
  cloudflare: { icon: "cloudflare", title: "Cloudflare" },
  confluence: { icon: "confluence", title: "Confluence" },
  dropout: { title: "Dropout" },
  exa: { title: "Exa" },
  firecrawl: { title: "Firecrawl" },
  gitlab: { icon: "gitlab", title: "GitLab" },
  gmail: { icon: "gmail", title: "Gmail" },
  google: { icon: "google", title: "Google" },
  "google-admin": { title: "Google Admin" },
  "google-calendar": { icon: "googlecalendar", title: "Google Calendar" },
  "google-contacts": { title: "Google Contacts" },
  "google-docs": { icon: "googledocs", title: "Google Docs" },
  "google-drive": { icon: "googledrive", title: "Google Drive" },
  "google-forms": { icon: "googleforms", title: "Google Forms" },
  "google-health": { title: "Google Health" },
  "google-maps": { icon: "googlemaps", title: "Google Maps" },
  "google-meet": { icon: "googlemeet", title: "Google Meet" },
  "google-photos": { icon: "googlephotos", title: "Google Photos" },
  "google-sheets": { icon: "googlesheets", title: "Google Sheets" },
  "google-slides": { icon: "googleslides", title: "Google Slides" },
  grafana: { icon: "grafana", title: "Grafana" },
  "home-assistant": { icon: "homeassistant", title: "Home Assistant" },
  jira: { icon: "jira", title: "Jira" },
  "jira-service-management": { title: "Jira Service Management" },
  linkedin: { title: "LinkedIn" },
  luma: { title: "Luma" },
  // The networks messages-bridges signs in, each a service of its own.
  "messages-bridges-twitter": { icon: "x", title: "X" },
  "messages-bridges-whatsapp": { icon: "whatsapp", title: "WhatsApp" },
  migros: { title: "Migros" },
  miro: { icon: "miro", title: "Miro" },
  nebula: { icon: "nebula", title: "Nebula" },
  obsidian: { icon: "obsidian", title: "Obsidian" },
  onepassword: { icon: "1password", title: "1Password" },
  patreon: { icon: "patreon", title: "Patreon" },
  planetscale: { icon: "planetscale", title: "PlanetScale" },
  plex: { icon: "plex", title: "Plex" },
  sbb: { letters: "SBB", title: "SBB" },
  simplelogin: { icon: "simplelogin", title: "SimpleLogin" },
  spotify: { icon: "spotify", title: "Spotify" },
  tailscale: { icon: "tailscale", title: "Tailscale" },
  todoist: { icon: "todoist", title: "Todoist" },
  trello: { icon: "trello", title: "Trello" },
  twitch: { icon: "twitch", title: "Twitch" },
  vercel: { icon: "vercel", title: "Vercel" },
  withings: { title: "Withings" },
  youtube: { icon: "youtube", title: "YouTube" },
  zendesk: { icon: "zendesk", title: "Zendesk" },
  zoho: { icon: "zoho", title: "Zoho" },
  "zoho-people": { title: "Zoho People" },
} as const satisfies Readonly<Record<string, Service>>;
