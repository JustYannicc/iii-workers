// Atlassian by API token, beside the sign-in of suite.ts: a token its person makes in two clicks at
// id.atlassian.com, with no OAuth app to register first. One service for Jira, Confluence and
// Service Management, so one token serves all three. The Jira worker registers it; the other two
// send as its accounts, which whoever runs the engine allows in connect's CONNECT_SENDERS.
//
// A token without scopes goes to the site's own address, where Atlassian documents it, and does
// what its person may do there. The functions build their paths for a sign-in
// (/ex/<product>/<cloud id>/…); here they become the site's.
import { NotOwner, ServiceUnavailable } from "connect/contracts";
import { defineService } from "connect/service";
import type { AccountCall, ReadingPost } from "connect/service";
import { Effect } from "effect";

import { ASSET_FILES, DESK_FILES, JIRA_FILES, WIKI_FILES } from "./files.ts";
import { HEADERS, standIn } from "./suite.ts";
import { DESK_WITHHELD, WIKI_WITHHELD } from "./withheld-names.ts";

type Kit = ReturnType<typeof defineService>;
type Call = AccountCall | ReadingPost;

/** The service's id, and its suite's: what CONNECT_SENDERS names. */
export const TOKEN_SERVICE = "atlassian-token";

/** Where a site answers. A stand-in has one address for every site; the name in it is for tenant_info. */
export const siteAddress = (site: string) =>
  standIn === undefined
    ? `https://${site}.atlassian.net`
    : `${standIn}/${site}`;

/** What a site's Assets lie under at its own address. */
const ASSETS = "/jsm/assets/";
const AT_SITE = "/gateway/api";

/** The prefix every document's paths go under for a sign-in, with connect filling in the cloud id. */
const SIGNED_IN = /^\/ex\/(?:jira|confluence)\/\{cloudId\}(?=\/)/u;

/** The path at the site's own address; undefined for one that is not the site's, such as Operations'. */
export const pathAtSite = (path: string): string | undefined => {
  const rest = path.replace(SIGNED_IN, "");
  if (rest === path) {
    return undefined;
  }
  return rest.startsWith(ASSETS) ? `${AT_SITE}${rest}` : rest;
};

export const tokenAccounts = defineService({
  about: "Jira, Confluence and Service Management with one token",
  api: {
    base_url: siteAddress("{site}"),
    files: [...JIRA_FILES, ...DESK_FILES, ...WIKI_FILES, ...ASSET_FILES].map(
      ({ method, path }) => ({ method, path: pathAtSite(path) ?? path })
    ),
    headers: HEADERS,
    // Atlassian's own x-ratelimit headers.
    // https://developer.atlassian.com/cloud/jira/platform/rate-limiting/
    limits: {},
    pass_headers: ["date"],
    withhold: [...DESK_WITHHELD, ...WIKI_WITHHELD],
  },
  auth: { in: "basic", type: "api_key" },
  connecting: {
    key_from: {
      how: "Press Create API token (not the one with scopes) and choose when it ends, a year at most. iii can then do what you can in Jira, Confluence and Service Management. It goes with the email address of your Atlassian account. If refused, ask your company's Atlassian admin whether tokens are allowed.",
      url: "https://id.atlassian.com/manage-profile/security/api-tokens",
    },
    site_from: {
      how: "Open Jira and copy the address from your browser. Its first part alone, before .atlassian.net, is enough too.",
    },
  },
  id: TOKEN_SERVICE,
  identity: {
    email: "emailAddress",
    id: "accountId",
    name: "displayName",
    path: "/rest/api/3/myself",
  },
  name: "Atlassian",
  site: {
    example: "your-company",
    kind: "label",
    name: "Your Atlassian address",
  },
});

/** What requests go through: connect's kit, or the same for an account that is a token. */
export type Sending = Pick<
  Kit,
  "download" | "send" | "sendHeld" | "sendWithHeaders"
>;

const notAtSite = () =>
  new ServiceUnavailable({
    reason:
      "an account connected with an API token does not reach them. They need an account signed in through an Atlassian app.",
    service: "On-call, alerts and status pages",
  });

const notAllowed = () =>
  new ServiceUnavailable({
    reason:
      "this engine does not let this worker use it. Whoever runs the engine names the worker for atlassian-token in connect's CONNECT_SENDERS.",
    service: "The Atlassian account with an API token",
  });

/** The request at the site's own address, without the cloud id when nothing names it any more. */
const atSite = <C extends Pick<Call, "params" | "path">>(asked: C) =>
  Effect.gen(function* toSite() {
    const path = pathAtSite(asked.path);
    if (path === undefined) {
      return yield* notAtSite();
    }
    const { cloudId, ...params } = asked.params ?? {};
    return {
      ...asked,
      params: path.includes("{cloudId}") ? { ...params, cloudId } : params,
      path,
    };
  });

/** A worker connect does not let send is told so in words: for the kit alone it is a fault. */
const allowed = <A, E, R>(sent: Effect.Effect<A, E, R>) =>
  sent.pipe(
    Effect.catchDefect((defect) =>
      defect instanceof NotOwner
        ? Effect.fail(notAllowed())
        : Effect.die(defect)
    )
  );

const withToken: Sending = {
  download: (call) =>
    atSite(call).pipe(Effect.flatMap(tokenAccounts.download), allowed),
  send: (call) =>
    atSite(call).pipe(Effect.flatMap(tokenAccounts.send), allowed),
  sendHeld: (call, held) =>
    atSite(call).pipe(
      Effect.flatMap((sent) => tokenAccounts.sendHeld(sent, held)),
      allowed
    ),
  sendWithHeaders: (call) =>
    atSite(call).pipe(Effect.flatMap(tokenAccounts.sendWithHeaders), allowed),
};

/** What an account's requests go through: the product's own service, or the token's. */
export const sendingAs = (kit: Kit, isToken: boolean): Sending =>
  isToken ? withToken : kit;
