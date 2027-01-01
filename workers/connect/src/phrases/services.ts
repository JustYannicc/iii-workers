// What services.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const servicesPhrases = {
  "services.withings-description":
    "Withings requires its OAuth endpoints, a confidential app, rotating grants and body.userid.",
  "services.agent-tools-worker":
    "{{service}} cannot be in the sign-in for agents: what those tools need is said by their product's own worker alone, so leave api.tools.scopes out",
  "services.own":
    "that id or suite is connect's own, so no worker's service can have it",
  "services.bad-id":
    "a service id needs 1 to 32 lowercase letters, digits or dashes, starting with a letter or digit",
  "services.words":
    "about, limited_to, known_limit, unticked_because and lasts.instead are plain words, 120 characters at most, with no address in them and so no dot inside a word",
  "services.removal-costs":
    "each kind in removal_costs has an id of its own, and one and several, in off and undone too, are plain words, 120 characters at most, with no address in them; several holds {count} once, where the number goes",
  "services.bad-name":
    "name is 1 to 48 letters, digits, spaces and .&'+()-, so connect can say it",
  "services.bad-suite-name":
    "suite.name is 1 to 48 letters, digits, spaces and .&'+()-, so connect can say it",
  "services.id-token-openid":
    "ID token identity requires OAuth and the openid scope.",
  "services.id-token-description":
    "Use identity.from id_token with id, name and issuer, HTTPS and a top-level token response. Leave out path and url. Use HTTPS for confirm_url if given.",
  "services.identity-path-or-url": "identity needs either path or url",
  "services.identity-path": "identity.path must be a path under api.base_url",
  "services.identity-url": "identity.url is not an HTTPS address",
  "services.api-check":
    "api.check needs a whole path under api.base_url with no query in it, a body only with POST, and a path no secret answer comes from",
  "services.api-switch":
    "api.switch needs a plain API name, codes api.errors declares, a whole path under api.base_url with no query in it, and an HTTPS page with {apis} in it",
  "services.browser-key-basic":
    "a key iii's browser starts a program with (checked_by.browser) is a key alone, never one sent as basic auth",
  "services.basic-no-name":
    "a key sent as basic auth goes in Authorization; leave name out",
  "services.user-secret-basic":
    "only a key sent as basic auth has a user, so user_is_secret goes with basic alone",
  "services.key-needs-name":
    "a key in the {{place}} needs the name it goes under",
  "services.place.header": "header",
  "services.place.query": "query",
  "services.header-cannot-carry":
    "the header auth.name names cannot carry a key",
  "services.headers-may-not-set":
    "api.headers may not set a header that belongs to the request or carries the credential",
  "services.client-id-header-may-not":
    "api.client_id_header may not be a header that belongs to the request or carries the credential",
  "services.client-id-header-oauth":
    "api.client_id_header is for a service people sign in to with an OAuth app",
  "services.declared":
    "{{service}} is declared by whoever runs the engine: no worker registers it.",
  "services.declared-suite":
    "{{service}} would join a sign-in whoever runs the engine declared for {{service2}}: only the declaration adds services to it.",
  "services.store-as-declared":
    "store_as is named only beside a description whoever runs the engine declares, never in one a worker registers.",
  "services.deliver-secret":
    "deliver.secret names where connect keeps a sign-in",
  "services.deliver-account":
    "deliver.secret with {ACCOUNT} delivers every account; it takes no deliver.account",
  "services.deliver-web":
    "a site's session stays in web-sessions; nothing is delivered",
  "services.deliver-mcp":
    "an MCP server keeps its own session in mcp-client; nothing is delivered",
  "services.mcp-client-declared":
    "{{service}}'s accounts are entries mcp-client keeps for connect: whoever runs the engine declares it; no worker registers it.",
  "services.github-cli-declared":
    "{{service}} is signed in to with GitHub's own command line tool: whoever runs the engine declares it; no worker registers it.",
  "services.sign-in-origins":
    "sign_in_origins takes origins only (scheme and host), and one it lists is not one",
  "services.center-host":
    "an Identity Center sign-in asks for the access portal's host: site.kind host",
  "services.center-identity":
    "an Identity Center sign-in is named by its access portal; it takes no identity",
  "services.center-suite":
    "an Identity Center sign-in is a suite of its own and is delivered to no worker",
  "services.discovered-token":
    "api.discovered is for a service whose account sends a token with each request",
  "services.discovered-path":
    "api.discovered.from.path is a path under api.base_url, such as /api/v2/resources",
  "services.discovered-regex":
    "api.discovered.bounds.host is not a regular expression",
  "services.discovered-whole":
    "api.discovered.bounds.host matches a whole host: it starts with ^ and ends with $",
  "services.discovered-alternation":
    "api.discovered.bounds.host has no alternation (|) outside a character class: every address matches one fixed shape",
  "services.discovered-fixed-domain":
    "api.discovered.bounds.host ends in a fixed domain after its last group, such as \\.plex\\.direct$",
  "services.discovered-groups":
    "api.discovered.bounds names groups {{count}} and {{count2}}; host has {{count3}}, and the two differ",
  "services.pin-link": "auth.link is an https address that holds {code}",
  "services.pin-origin":
    "auth.origin is an https origin (scheme and host), such as https://plex.tv",
  "services.pin-origin-public":
    "auth.origin is a public host: not this machine, a home network or a tailnet",
  "services.pin-paths":
    "auth.start.path and auth.poll.path are paths under api.base_url",
  "services.pin-poll-id": "auth.poll.path holds {id}, the code's id",
  "services.pin-headers":
    "auth.name, auth.client_header and auth.product_header are three different headers, none of them Authorization",
  "services.pin-product": "auth.product names this connect to the service",
  "services.pin-identity":
    "a sign-in by code needs identity, to tell whose account it is",
  "services.pin-no-site":
    "a sign-in by code has no site of its own and is delivered to no worker",
  "services.key-fields-most":
    "auth.fields names {{count}} fields; at most {{count2}}",
  "services.key-fields-secret":
    "auth.fields names a field that reads as a secret; a plain field is never one, and the secret is the key",
  "services.key-fields-twice": "auth.fields names a field twice",
  "services.renewal-refused":
    "auth.renewal_refused is a field at the top of the token endpoint's answer and the exact values that mean the refresh token is over",
  "services.token-refused":
    "api.token_refused needs a field, a dotted path such as errors.0.message, and at least one value, each a code or a message as the service writes it, such as invalid_auth or Invalid access token.",
  "services.key-ends":
    "auth.ends needs an identity request, a path under the API, such as /tokens/self, and one top-level field of its answer. auth.renews needs auth.ends, and plain paths and fields too.",
  "services.errors-at":
    "errors.at is a JSON pointer, or a list of them: each empty, or starting with /",
  "services.refused-fields":
    "refused_fields is a JSON pointer to an object: it starts with /",
  "services.secret-answers":
    "api.secret_answers takes paths under base_url: each starts with /, holds no .., // or %, and names a segment other than *",
  "services.vendor-sites":
    "give distinct public product hosts, with at most one path segment each, and leave out setup and developer pages",
  "services.unsafe-address": "an address it names is not an HTTPS address",
  "services.web-site-suite":
    "a service of a site has the site's name as its id, or as its suite",
  "services.needs-identity":
    "a service people sign in to needs identity, to tell whose account a sign-in is",
  "services.scope-param":
    "scope_param may not be a parameter connect sets or one authorization_params sets",
  "services.authorization-params":
    "authorization_params may not set a parameter connect sets",
  "services.is": "is",
  "services.is-not": "is not",
  "services.suite-kind":
    "a suite is one or the other: {{service}} {{kind}} used through a site's own pages and {{service2}} in {{suite}} is the other kind; {{service2}} has to be forgotten first, by its own worker or on the Connections page",
  "services.suite-is-service":
    "{{suite}} is a service of its own and cannot be a suite",
  "services.suite-of-others":
    "{{service}} is the suite of other services; register it with its own id as its suite",
  "services.suite-differs":
    "{{service}} signs in differently from {{service2}}, which is in the same suite: a suite has one sign-in",
  "services.owner-read-suite":
    "{{service}} has its own worker read its key, so it keeps a suite of its own; it names {{suite}}",
  "services.owner-read-worker":
    "{{service}} has its own worker read its key, which only the worker named like its id (or the one CONNECT_SERVICE_OWNERS names for it) may register",
  "services.site-worker-only":
    "{{service}} is a service of a site: only the site's own worker (or the one CONNECT_SERVICE_OWNERS names for it) registers its services",
  "services.owner-reads-listed":
    "{{service}} asks that its own worker read its key (auth.read_by: owner), which only a service named in CONNECT_OWNER_READS may",
  "services.apps-one-site":
    "{{suite}}'s apps belong to one site: give the site this one was registered at",
  "services.takes-key": "{{suite}} takes a key; it has no OAuth app",
  "services.client-secret-is-sign-in":
    "the client secret given names a sign-in; a client secret is kept under a name of its own",
  "services.no-services": "{{suite}} has no services",
  "services.not-kept":
    "The client secret could not be kept. Try again in a moment.",
} as const satisfies Phrases<"services">;
