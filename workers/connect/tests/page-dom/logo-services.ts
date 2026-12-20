// Stand-ins for connect::services::list and connect::accounts::list (src/contracts.ts,
// src/services.ts and src/accounts.ts). IDs and labels come from the workers' src/service.ts,
// including the Google, Atlassian and Zoho suite descriptions. Accounts are invented.
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";

type Takes = ServiceEntry["takes"];

const service = (id: string, name: string, takes: Takes): ServiceEntry => ({
  accounts: [],
  id,
  name,
  sign_in_url: `https://engine.example.com/connect#${id}`,
  suite: id,
  suite_name: name,
  takes,
});

// AWS uses src/connect.ts, Migros src/migros/service.ts and Audible also src/web.ts.
// Luma's three services have separate sign-ins, even though they share a logo.
export const singles = [
  service("asvz", "ASVZ", "web"),
  service("aws", "AWS", "sign_in"),
  service("beeper", "Beeper", "key"),
  service("exa", "Exa", "key"),
  service("firecrawl", "Firecrawl", "key"),
  service("gitlab", "GitLab", "sign_in"),
  service("grafana", "Grafana", "key"),
  service("home-assistant", "Home Assistant", "key"),
  service("linkedin", "LinkedIn", "web"),
  service("luma", "Luma account", "web"),
  service("luma-api", "Luma", "key"),
  service("luma-feed", "Luma calendar feed", "key"),
  service("migros", "Migros", "web"),
  service("miro", "Miro", "sign_in"),
  service("patreon", "Patreon", "sign_in"),
  service("planetscale", "PlanetScale", "sign_in"),
  service("sample-service", "Sample Service", "key"),
  service("sbb", "SBB (SwissPass sign-in only)", "web"),
  service("simplelogin", "SimpleLogin", "key"),
  service("spotify", "Spotify", "sign_in"),
  service("todoist", "Todoist", "sign_in"),
  service("trello", "Trello", "sign_in"),
  service("twitch", "Twitch", "sign_in"),
  service("vercel", "Vercel", "key"),
  service("withings", "Withings", "sign_in"),
  service("zendesk", "Zendesk", "sign_in"),
];

export const audible = [
  { ...service("audible-app", "Audible", "sign_in"), owner: "audible" },
  {
    ...service("audible", "Audible website", "web"),
    connecting: { part_of: "audible-app" },
    owner: "audible",
  },
];

const inputs = {
  gmail: [
    {
      kind: "file",
      label: "Your S/MIME certificate and private key (.p12)",
      name: "smime-pkcs12",
      once: true,
    },
    {
      kind: "text",
      label: "The password of that .p12 file, if it has one",
      name: "smime-key-password",
      once: true,
    },
  ],
  "google-admin": [
    {
      kind: "text",
      label: "The password to give the user you create or change next",
      name: "user-password",
      once: true,
    },
  ],
} satisfies Record<string, ServiceEntry["inputs"]>;

const connected = (
  suite: string,
  title: string,
  members: Readonly<Record<string, string>>,
  takes: Takes = "sign_in"
) => {
  const services = Object.entries(members).map(([id, name]): ServiceEntry => {
    const entry = {
      ...service(id, name, takes),
      accounts: ["main"],
      suite,
      suite_name: title,
    };
    return id === "gmail" || id === "google-admin"
      ? { ...entry, inputs: inputs[id] }
      : entry;
  });
  const account: Account = {
    account: "main",
    connected_at: "2026-02-20T09:00:00Z",
    default: true,
    identity: { id: "u1", name: "ada@example.com" },
    labels: ["personal"],
    scopes: [],
    service: suite,
    services: Object.keys(members),
    sign_in_url: `https://engine.example.com/connect/start?service=${services[0]?.id}&account=main&again=1`,
    status: "connected",
  };
  return { account, services, suite };
};

export const groups = [
  connected("atlassian", "Atlassian", {
    confluence: "Confluence",
    jira: "Jira",
    "jira-service-management": "Jira Service Management",
  }),
  connected("google", "Google", {
    gmail: "Gmail",
    "google-admin": "Google Admin",
    "google-calendar": "Google Calendar",
    "google-contacts": "Google Contacts",
    "google-contacts-directory": "Google Contacts directory",
    "google-docs": "Google Docs",
    "google-drive": "Google Drive",
    "google-forms": "Google Forms",
    "google-health": "Google Health",
    "google-health-cycle": "Google Health (cycle)",
    "google-health-heart-rhythm": "Google Health (ECG and irregular rhythm)",
    "google-health-location": "Google Health (workout routes)",
    "google-health-mind": "Google Health (moods, symptoms, mindfulness)",
    "google-health-nutrition": "Google Health (food and water)",
    "google-health-profile": "Google Health (profile)",
    "google-meet": "Google Meet",
    "google-photos": "Google Photos",
    "google-photos-library": "Google Photos Library",
    "google-sheets": "Google Sheets",
    "google-slides": "Google Slides",
    youtube: "YouTube",
    "youtube-manage": "YouTube (changes)",
  }),
  connected(
    "google-maps",
    "Google Maps",
    {
      "google-maps-air-quality": "Google Maps Air Quality",
      "google-maps-geocoding": "Google Maps Geocoding",
      "google-maps-places": "Google Maps Places",
      "google-maps-routes": "Google Maps Routes",
      "google-maps-weather": "Google Maps Weather",
    },
    "key"
  ),
  connected("plex", "Plex", {
    "plex-tv": "Plex",
    "plex-community": "Plex community",
    "plex-discover": "Plex Discover",
    "plex-metadata": "Plex metadata",
  }),
  connected("zoho", "Zoho", { "zoho-people": "Zoho People" }),
];
