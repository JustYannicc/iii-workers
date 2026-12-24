// Each service a worker of ours offers, by the id Connect and the worker use, with its name and
// the slug of its logo. A product whose own mark no source has wears its vendor's (Google Admin,
// Jira Service Management). One whose vendor has no mark we may ship (ASVZ, Luma, SBB), or only one
// too wide to read in a small square (Zoho), names the vendor's `site` instead: Connect fetches the
// icon from there while it runs. `pnpm check:worker` fails for a service with neither.
// A more specific id Connect uses (`luma-api`, `plex-tv`, `google-maps-routes`) takes the entry of
// the longest id here it starts with. Some ids have no worker of ours behind them: the ones a deployment declares to Connect
// (`cloudflare`, `github`, `notion`), iii's own workers (`judge-typesafe`, `mcp-client`) and the
// models a page names (`claude`, `codex`, `grok`, `openai`, `xai`).
// `scripts/generate.ts` copies only the icons named here into `icons.ts`.

export interface Service {
  readonly title: string;
  readonly icon?: string;
  /** Where there is no icon: the vendor's public https page to fetch its site icon from. */
  readonly site?: string;
  /** Only for this very id, never for a longer one that starts with it. */
  readonly exact?: true;
}

export const SERVICES = {
  anki: { site: "https://ankiweb.net/", title: "Anki" },
  "apple-health": { site: "https://www.apple.com/", title: "Apple Health" },
  asvz: { site: "https://www.asvz.ch/", title: "ASVZ" },
  atlassian: { icon: "atlassian", title: "Atlassian" },
  audible: { icon: "audible", title: "Audible" },
  aws: { icon: "aws", title: "AWS" },
  chatgpt: { icon: "openai", title: "ChatGPT" },
  claude: { icon: "claude", title: "Claude" },
  clerk: { icon: "clerk", title: "Clerk" },
  cloakbrowser: { site: "https://cloakbrowser.dev/", title: "CloakBrowser" },
  cloudflare: { icon: "cloudflare", title: "Cloudflare" },
  codex: { icon: "openai", title: "Codex" },
  confluence: { icon: "confluence", title: "Confluence" },
  dropout: { site: "https://www.dropout.tv/", title: "Dropout" },
  exa: { icon: "exa", title: "Exa" },
  firecrawl: { icon: "firecrawl", title: "Firecrawl" },
  gateway: { icon: "own-gateway", title: "Gateway" },
  github: { icon: "github", title: "GitHub" },
  gitlab: { icon: "gitlab", title: "GitLab" },
  gmail: { icon: "gmail", title: "Gmail" },
  google: { icon: "google", title: "Google" },
  "google-admin": { icon: "google", title: "Google Admin" },
  "google-calendar": { icon: "googlecalendar", title: "Google Calendar" },
  "google-cloud": { icon: "googlecloud", title: "Google Cloud" },
  "google-contacts": { icon: "google", title: "Google Contacts" },
  "google-docs": { icon: "googledocs", title: "Google Docs" },
  "google-drive": { icon: "googledrive", title: "Google Drive" },
  "google-forms": { icon: "googleforms", title: "Google Forms" },
  "google-health": { icon: "google", title: "Google Health" },
  "google-maps": { icon: "googlemaps", title: "Google Maps" },
  "google-meet": { icon: "googlemeet", title: "Google Meet" },
  "google-photos": { icon: "googlephotos", title: "Google Photos" },
  "google-sheets": { icon: "googlesheets", title: "Google Sheets" },
  "google-slides": { icon: "googleslides", title: "Google Slides" },
  grafana: { icon: "grafana", title: "Grafana" },
  grok: { icon: "grok", title: "Grok" },
  "home-assistant": { icon: "homeassistant", title: "Home Assistant" },
  jira: { icon: "jira", title: "Jira" },
  "jira-service-management": {
    icon: "atlassian",
    title: "Jira Service Management",
  },
  "judge-typesafe": { icon: "typesafe", title: "TypeSafe" },
  kernel: { site: "https://www.kernel.sh/", title: "Kernel" },
  linkedin: { icon: "linkedin", title: "LinkedIn" },
  luma: { site: "https://luma.com/", title: "Luma" },
  "mcp-client": { icon: "modelcontextprotocol", title: "MCP" },
  "messages-bridges": {
    exact: true,
    icon: "own-messages",
    title: "Messages Bridges",
  },
  // The networks messages-bridges signs in, each a service of its own.
  "messages-bridges-signal": { icon: "signal", title: "Signal" },
  "messages-bridges-telegram": { icon: "telegram", title: "Telegram" },
  "messages-bridges-twitter": { icon: "x", title: "X" },
  "messages-bridges-whatsapp": { icon: "whatsapp", title: "WhatsApp" },
  migros: { site: "https://www.migros.ch/", title: "Migros" },
  miro: { icon: "miro", title: "Miro" },
  nebula: { icon: "nebula", title: "Nebula" },
  notion: { icon: "notion", title: "Notion" },
  npm: { icon: "npm", title: "npm" },
  obsidian: { icon: "obsidian", title: "Obsidian" },
  onepassword: { icon: "1password", title: "1Password" },
  openai: { icon: "openai", title: "OpenAI" },
  patreon: { icon: "patreon", title: "Patreon" },
  planetscale: { icon: "planetscale", title: "PlanetScale" },
  plex: { icon: "plex", title: "Plex" },
  posthog: { icon: "posthog", title: "PostHog" },
  sbb: { site: "https://digital.sbb.ch/de/", title: "SBB" },
  sentry: { icon: "sentry", title: "Sentry" },
  simplelogin: { icon: "simplelogin", title: "SimpleLogin" },
  slack: { icon: "slack", title: "Slack" },
  spotify: { icon: "spotify", title: "Spotify" },
  tailscale: { icon: "tailscale", title: "Tailscale" },
  todoist: { icon: "todoist", title: "Todoist" },
  trello: { icon: "trello", title: "Trello" },
  twitch: { icon: "twitch", title: "Twitch" },
  vercel: { icon: "vercel", title: "Vercel" },
  withings: { site: "https://developer.withings.com/", title: "Withings" },
  workos: { icon: "workos", title: "WorkOS" },
  xai: { icon: "grok", title: "xAI" },
  youtube: { icon: "youtube", title: "YouTube" },
  zendesk: { icon: "zendesk", title: "Zendesk" },
  zoho: { site: "https://www.zoho.com/", title: "Zoho" },
  "zoho-people": { site: "https://www.zoho.com/", title: "Zoho People" },
} as const satisfies Readonly<Record<string, Service>>;
