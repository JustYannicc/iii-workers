// Synthetic list answers. The services follow page-dom/logo-services, with the site fields
// from aws/src/connect, web rows like Luma and declared keys like ui-declared.
import * as Schema from "effect/Schema";
import type { fakeConsole } from "iii-effect-ui/testing";

import {
  accountsFromVault,
  canSignInHereFn,
  signInReadiness,
  webCanSignInFn,
} from "../src/contracts.ts";
import type { Installation } from "../ui/src/page-lists.ts";
import type { StepRow } from "../ui/src/steps.ts";
import type { Account, ServiceEntry, Snapshot } from "../ui/src/suites.ts";

export const service = (
  id: string,
  name: string,
  takes: ServiceEntry["takes"]
): ServiceEntry => ({
  accounts: [],
  id,
  name,
  sign_in_url: `https://engine.example.com:3111/connect/start?service=${id}`,
  suite: id,
  suite_name: name,
  takes,
});

const key = (id: string, name: string): ServiceEntry => ({
  ...service(id, name, "key"),
  declared: { kind: "key", owner: "running", readers: "owner" },
});

// keys.ts starts a paste under new-<hex> and names the key for the member service.
// accounts.ts omits key_unchecked after first use but retains identity_unknown. Nothing can check it
// until a test says otherwise (`proof`).
export const keyAccount = (id: string, account = id): Account => ({
  account,
  connected_at: "2026-03-01T09:00:00Z",
  default: true,
  identity: { id: "key:0123456789abcdef", name: "new-1a2b3c4d" },
  identity_unknown: true,
  key_unchecked: true,
  proof: "none",
  labels: [],
  named: false,
  scopes: [],
  service: id,
  services: [id],
  sign_in_url: `https://engine.example.com:3111/connect/start?service=${id}&account=${account}&again=1`,
  status: "connected",
});

const maps = ["Air Quality", "Geocoding", "Places", "Routes", "Weather"].map(
  (member) => ({
    ...service(
      `google-maps-${member.toLowerCase().replaceAll(" ", "-")}`,
      `Google Maps ${member}`,
      "key"
    ),
    owner: "google-maps",
    suite: "google-maps",
    suite_name: "Google Maps",
  })
);

export const listed: Snapshot = {
  accounts: [
    keyAccount("exa", "exa-2"),
    keyAccount("firecrawl"),
    {
      ...keyAccount("google-maps", "google-maps-geocoding"),
      services: maps.map(({ id }) => id),
    },
  ],
  clients: [],
  services: [
    service("tailscale", "Tailscale", "sign_in"),
    service("slack", "Slack", "sign_in"),
    // luma/src/service.ts makes its two independent keys alternatives on the web row.
    service("luma", "Luma", "web"),
    {
      ...service("luma-api", "Luma Plus hosting calendar", "key"),
      connecting: { part_of: "luma" },
    },
    {
      ...service("luma-feed", "Luma personal calendar feed", "key"),
      connecting: { part_of: "luma" },
    },
    {
      ...service("zoo", "Zoo", "sign_in"),
      connecting: { not_yet: "This sign-in isn't ready yet." },
    },
    service("nebula", "Nebula", "web"),
    service("dropout", "Dropout", "web"),
    service("asvz", "ASVZ", "web"),
    service("gitlab", "GitLab", "sign_in"),
    key("github", "GitHub"),
    key("cloudflare-dns", "Cloudflare DNS"),
    key("jev", "Jev"),
    service("exa", "Exa", "key"),
    service("firecrawl", "Firecrawl", "key"),
    ...maps,
    {
      ...service("aws", "AWS", "sign_in"),
      site: "SSO Start URL host from Access keys in the AWS access portal",
      site_kind: "host",
      site_region: "SSO Region from IAM Identity Center credentials",
    },
    {
      ...service("home-exit-node", "Home exit node", "key"),
      declared: {
        kind: "one_time",
        logo: "tailscale",
        owner: "running",
        readers: "owner",
      },
    },
  ],
  unserved: [
    {
      id: "old",
      name: "Old calendar",
      suite: "old",
      suite_name: "Old calendar",
    },
  ],
};

// connect::connections::list from #744, with its sample configuration id and vault field.
export const vault: Installation = {
  name: "1Password",
  needs: [{ key: { env: "ACCESS", why: "Set on the machine." } }],
  settings: { configuration_id: "sample-backend", field: "vault" },
  status: {
    said: "Set up 1Password access on the server.",
    state: "needs_attention",
  },
  worker: "onepassword",
};

export const apps: Installation[] = [
  vault,
  { worker: "aws", needs: ["account"] },
  { worker: "google-maps", needs: ["account"] },
  { worker: "gitlab", needs: ["account"] },
  { worker: "messages-bridges", needs: ["account", "sign_in_by_hand"] },
  ...["asvz", "dropout", "nebula"].map((worker): Installation => ({
    worker,
    needs: ["account", "sign_in_by_hand"],
  })),
];

// connect::steps::list, as in page-dom/steps. The title belongs to the person.
export const several: StepRow = {
  accounts: ["Personal", "Office", "Travel"].map((title, index) => ({
    account: `account-${index}`,
    name: `+1 202 555 010${index}`,
    status: "connected",
    title,
  })),
  accounts_kept: "several",
  id: "messages-bridges-whatsapp",
  name: "WhatsApp",
  reach: "running",
  worker: "messages-bridges",
};

// messages-bridges/src/registration.ts permits one WhatsApp account.
export const chat: StepRow = {
  ...several,
  accounts: several.accounts.slice(0, 1),
  accounts_kept: "one",
};

const readReadiness = Schema.decodeUnknownSync(signInReadiness.input);
const readAnswer = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown)
);

/**
 * Connect's one answer about every row's sign-in, from what `answer` says of each service through
 * can-sign-in-here and web-can-sign-in, whose answers it holds.
 */
export const readinessFrom = async (
  answer: Parameters<typeof fakeConsole>[0],
  { here = [], web = [] }: typeof signInReadiness.input.Type
) => {
  const each = async (id: string, services: readonly string[]) =>
    await Promise.all(
      services.map(async (name) => ({
        ...readAnswer(await answer(id, { service: name })),
        service: name,
      }))
    );
  const [hereAnswers, webAnswers] = await Promise.all([
    each(canSignInHereFn.id, here),
    each(webCanSignInFn.id, web),
  ]);
  return { here: hereAnswers, web: webAnswers };
};

/** `answer` with that one answer added. */
export const withReadiness =
  (
    answer: Parameters<typeof fakeConsole>[0]
  ): Parameters<typeof fakeConsole>[0] =>
  async (id, payload) =>
    id === signInReadiness.id
      ? await readinessFrom(answer, readReadiness(payload))
      : await answer(id, payload);

const awsRead = Schema.is(Schema.Struct({ service: Schema.Literal("aws") }));
const listAnswers =
  (workers: readonly Installation[]): Parameters<typeof fakeConsole>[0] =>
  (id, payload) => {
    switch (id) {
      case "connect::connections::list": {
        return { workers };
      }
      case "connect::keeper::status": {
        return { keeper: "onepassword", state: "working" };
      }
      case "connect::steps::list": {
        return { services: [chat] };
      }
      case "connect::services::list": {
        return { services: listed.services, unserved: listed.unserved };
      }
      case "connect::clients::list": {
        return { clients: listed.clients };
      }
      case accountsFromVault.id: {
        return { accounts: [] };
      }
      case "connect::accounts::list": {
        return { accounts: listed.accounts };
      }
      case "connect::limits": {
        return { accounts: [], low_percent: 10, services: [] };
      }
      case "connect::site-icons::list": {
        return { icons: [] };
      }
      case "connect::accounts::can-sign-in-here": {
        if (awsRead(payload)) {
          return {
            ready: false,
            why: "not_oauth",
            reason: "This service is not signed in through a consent page.",
          };
        }
        return { ready: true };
      }
      case "connect::accounts::web-can-sign-in": {
        return { ready: true };
      }
      case "connect::mcp-clients::shown": {
        return { clients: [] };
      }
      default: {
        throw new Error(`Unexpected call to ${id}`);
      }
    }
  };

export const answers = (
  workers: readonly Installation[]
): Parameters<typeof fakeConsole>[0] => withReadiness(listAnswers(workers));
