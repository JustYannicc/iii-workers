import { BlockList, isIP } from "node:net";

import { listClients } from "connect/contracts";
import { Effect, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { setupOAuthClients } from "./contracts.ts";

// Decode only the callback. The rest of the server inventory stays out of setup.
const listServers = defineFunction({
  id: "mcp-client::servers::list",
  description: "Reads the OAuth callback advertised by mcp-client.",
  readOnly: true,
  input: Schema.Struct({}),
  output: Schema.Struct({ callback_url: Schema.String }),
});

type Callback = typeof setupOAuthClients.output.Type.callbacks.connect;

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");
const bare = (host: string) =>
  host.startsWith("[") ? host.slice(1, -1) : host;
const isLocal = (host: string) => {
  const address = bare(host);
  if (isIP(address) === 0) {
    return /(?:^|\.)localhost\.?$/iu.test(host);
  }
  return loopback.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
};

// Google refuses a redirect URI on a raw IP address (other than localhost), on a host without a
// public top-level domain, or with a fragment:
// https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation
// Private and reserved names (RFC 6761, RFC 7686, RFC 8375 and the usual private ones) are
// refused here; a name under some other top-level domain Google does not know still is there.
const RESERVED_NAME =
  /(?:^|\.)(?:local|internal|lan|localdomain|home\.arpa|home|corp|test|example|invalid|onion)$/iu;
const isPublicName = (host: string) =>
  isIP(bare(host)) === 0 &&
  host.includes(".") &&
  !host.endsWith(".") &&
  !RESERVED_NAME.test(host);

/** A space, a control character or a backslash, which the URL parser drops or rewrites. */
const hasDropped = (text: string) => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.codePointAt(index) ?? 0;
    if (code <= 0x20 || code === 0x7f || code === 0x5c) {
      return true;
    }
  }
  return false;
};

const classify = (
  owner: "connect" | "mcp-client",
  uri: string | undefined
): Callback => {
  const url = uri === undefined ? null : URL.parse(uri);
  if (url === null || uri === undefined) {
    return { state: "unknown", reason: `unknown here, see ${owner}` };
  }
  if (url.protocol !== "https:" || isLocal(url.hostname)) {
    return {
      state: "no_public_callback",
      reason:
        owner === "connect"
          ? "Connect has no public callback (check public_url)"
          : "mcp-client has no public callback (III_MCP_CLIENT_PUBLIC_URL unset)",
    };
  }
  if (
    !isPublicName(url.hostname) ||
    url.username !== "" ||
    url.password !== "" ||
    uri.includes("#") ||
    // The URL parser drops spaces, tabs and newlines the URI is then handed back with.
    hasDropped(uri)
  ) {
    return {
      state: "no_public_callback",
      reason:
        owner === "connect"
          ? "Connect's callback is not an address Google accepts: https on a public domain name, without user info or a fragment (check public_url)"
          : "mcp-client's callback is not an address Google accepts: https on a public domain name, without user info or a fragment (check III_MCP_CLIENT_PUBLIC_URL)",
    };
  }
  return { state: "available", redirect_uri: uri };
};

type Client = typeof setupOAuthClients.output.Type.connect_client;
type GoogleClient = (typeof listClients.output.Type.clients)[number];

const unavailable = (state: "google_suite_missing" | "unknown") => ({
  client: { state },
  callbacks: { connect: classify("connect", undefined) },
});

const fromConnect = (
  clients: readonly GoogleClient[],
  ref: string | undefined
) => {
  const google = clients.filter((row) => row.suite === "google");
  if (google.length === 0) {
    return unavailable("google_suite_missing");
  }
  const usable = google.filter((row) => row.state === "set");
  const matches =
    ref === undefined ? usable : usable.filter((row) => row.client_ref === ref);
  const [first] = matches;
  const row = first ?? google.find((item) => item.client_ref === undefined);
  if (row === undefined || (ref !== undefined && matches.length !== 1)) {
    return unavailable("unknown");
  }
  // A default can differ from the client bound to the account. Only a shared callback
  // is safe to suggest until the person chooses an app.
  const target = row.next_redirect_uri ?? row.redirect_uri;
  if (
    matches.some(
      (item) =>
        item.redirect_uri !== row.redirect_uri ||
        (item.next_redirect_uri ?? item.redirect_uri) !== target
    )
  ) {
    return unavailable("unknown");
  }
  const client: Client =
    matches.length === 1 && row.client_id !== undefined
      ? { state: "set", client_id: row.client_id }
      : { state: row.state };
  const connect = classify("connect", target);
  const callbacks =
    target === row.redirect_uri
      ? { connect }
      : { connect, connect_sign_in: classify("connect", row.redirect_uri) };
  return { client, callbacks };
};

const connectCallback = (ref: string | undefined) =>
  call(listClients, {}).pipe(
    Effect.match({
      onSuccess: ({ clients }) => fromConnect(clients, ref),
      onFailure: () => unavailable("unknown"),
    })
  );
const mcpCallback = call(listServers, {}).pipe(
  Effect.match({
    onSuccess: ({ callback_url }) => classify("mcp-client", callback_url),
    onFailure: () => classify("mcp-client", undefined),
  })
);

const pickClient = (client: Client) => {
  if (client.state === "set") {
    return client.client_id === undefined
      ? "Choose the app in Connections under Google. Match its client ID in Google Auth Platform or run setup with its client_ref from connect::clients::list. Never assume the default is the account’s app."
      : "Under Clients, select the Web application matching connect_client.client_id. Check the project if the ID is missing from the list.";
  }
  if (client.state !== "needed") {
    return "Confirm the Google suite and client in Connect before choosing a Web application for it.";
  }
  return "Under Clients, choose Create client and select Web application. You can also use Credentials → Create credentials → OAuth client ID.";
};

const steps = (
  client: Client,
  {
    connect,
    connect_sign_in,
    mcp_client: mcp,
  }: typeof setupOAuthClients.output.Type.callbacks
) => [
  "Open Google Auth Platform in this project. Under Branding, configure the app name, support email and contact information.",
  "Under Audience, choose Internal for a Workspace-only app or External. For External, press Publish app before anyone signs in: in Testing, every sign-in ends after 7 days.",
  "Enable the required APIs in APIs & Services. Configure their OAuth scopes under Data Access.",
  pickClient(client),
  connect.state === "available"
    ? "For Connect, add callbacks.connect.redirect_uri exactly under Authorized redirect URIs and save. For a new client, enter its ID and secret directly on Connections under Google."
    : "Resolve the Connect callback state and run setup again before registering its redirect URI.",
  ...(connect_sign_in === undefined
    ? []
    : [
        "Sign-ins still use callbacks.connect_sign_in. Wait until Connect switches to the registration address and it is reachable before signing in.",
      ]),
  mcp.state === "available"
    ? "In the same project, create a separate Web application for mcp-client. Add callbacks.mcp_client.redirect_uri exactly under Authorized redirect URIs and save."
    : "Resolve the mcp-client callback state and run setup again before registering its separate Web application in this project.",
  "The operator stores the MCP client secret in the secrets worker and gives mcp-client its reference. One Web client covers all accounts and all Google MCP servers.",
  "To share a single Web client instead, add both available redirect URIs to that client.",
  "Match each URI exactly, including scheme, case and trailing slash. Changes can take minutes to hours to propagate. Google provides no public API to read back the saved redirect list. Verify it in the console.",
  "For each Google MCP server at https://<service>.googleapis.com/mcp, enable the product API in the project with google-cloud::services::enable or the API Library. In IAM, have an administrator grant roles/mcp.toolUser and the resource's own IAM permissions.",
];

export const setupOAuthClientsLive = implement(
  setupOAuthClients,
  ({ project_id, client_ref, services = [] }) =>
    Effect.gen(function* setup() {
      const log = yield* EvlogLogger;
      const { connect, mcp_client } = yield* Effect.all(
        { connect: connectCallback(client_ref), mcp_client: mcpCallback },
        { concurrency: "unbounded" }
      );
      const callbacks = { ...connect.callbacks, mcp_client };
      const products = new Set([
        "cloudresourcemanager.googleapis.com",
        "serviceusage.googleapis.com",
        ...services,
      ]);
      const page = (path: string) =>
        `https://console.cloud.google.com/${path}?project=${encodeURIComponent(project_id)}`;
      log.set({
        cloud: {
          project_id,
          connect: callbacks.connect.state,
          mcp_client: callbacks.mcp_client.state,
        },
      });
      return {
        outcome: "unavailable_by_api" as const,
        why: "No public Google API creates, reads or edits Google Sign-In Web OAuth clients or their authorized redirect URIs. IAM workforce and IAP clients serve different purposes and are not used here.",
        links: {
          branding: page("auth/branding"),
          audience: page("auth/audience"),
          clients: page("auth/clients"),
          api_credentials_page: page("apis/credentials"),
          create_client: page("auth/clients/create"),
          scopes: page("auth/scopes"),
          iam: page("iam-admin/iam"),
          library: [...products].map((service) => ({
            service,
            url: page(`apis/library/${encodeURIComponent(service)}`),
          })),
        },
        callbacks,
        connect_client: connect.client,
        steps: steps(connect.client, callbacks),
      };
    })
);
