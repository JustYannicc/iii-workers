// Each tool as this worker runs it: whose account it uses, how it is pointed at the way out inside
// its container, the read that shows it works, and the addresses whose answers are a credential.
import type { ToolName } from "./contracts.ts";

/** Where a tool finds its service: container/inside.ts puts the host and port it listens at here. */
const HOST = "{here}";
const ADDRESS = `http://${HOST}`;

/** What a tool holds in place of a sign-in. It opens nothing. Vercel takes no dash in one. */
const PLACEHOLDER = "placeholderNotASignIn";

/** Where at a service a tool's requests go: all that connect records of an address. */
export const TEMPLATES = {
  gitlab: "/api/v4/{+raw}",
  npm: "/-/{+raw}",
  package: "/{name}",
  planetscale: "/v1/{+raw}",
  vercel: "/{all*}",
} as const;

export interface Place {
  readonly params: Readonly<Record<string, string>>;
  readonly template: keyof typeof TEMPLATES;
}

/** What follows `start` in a path, when something does. */
const after = (start: string, pathname: string) =>
  pathname.startsWith(start) && pathname.length > start.length
    ? pathname.slice(start.length)
    : undefined;

/** One part of a path as it reads; as it came when it is no valid encoding. */
export const decoded = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

export interface Tool {
  /** Arguments before the caller's. */
  readonly before: readonly string[];
  /** The commands it may be started with, where some would run somebody else's code. */
  readonly commands?: readonly string[];
  /** A small read that needs the account and changes nothing. */
  readonly check: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** Files it reads, by name under its home folder. */
  readonly files: Readonly<Record<string, string>>;
  /** Whether a path's answer is, or may hold, a credential. Judged on its decoded segments. */
  readonly holdsCredentials: (segments: readonly string[]) => boolean;
  /**
   * Where a request of the tool goes at its service: a template and its
   * values. None for an address outside the part of the service the tool may reach.
   */
  readonly at: (pathname: string) => Place | undefined;
  /** The service in connect whose accounts it uses, and its name for a person. */
  readonly service: string;
  readonly serviceName: string;
}

/**
 * GitLab's paths name a project or group by its own path, whose first part may be called anything.
 * What follows an encoded slash is still judged: GitLab may read it as a part of the address, and a
 * project that is called like a closed address is then refused too.
 */
const withoutNames = (segments: readonly string[]) =>
  // What lies in a repository is its files and branches, by names that are the person's too.
  segments[5] === "repository" && segments[4]?.includes("/") === false
    ? []
    : segments.map((segment, at) =>
        ["groups", "projects", "users"].includes(segments[at - 1] ?? "")
          ? segment.split("/").slice(1).join("/")
          : segment
      );

const anyOf = (names: readonly string[]) => {
  const closed = new Set(names);
  return (segments: readonly string[]) =>
    segments.some((segment) =>
      // A service may read an encoded slash as a real one, and drop an ending such as .json.
      segment
        .toLowerCase()
        .split("/")
        .some((piece) => closed.has(piece.replace(/\.[a-z]+$/u, "")))
    );
};

const gitlabCredentials = anyOf([
  "access_tokens",
  "applications",
  "cluster_agents",
  "deploy_tokens",
  "direct_access",
  "feature_flags_client",
  "impersonation_tokens",
  "integrations",
  "personal_access_tokens",
  "runners",
  "secure_files",
  "service_accounts",
  "services",
  "settings",
  "state",
  "triggers",
  "variables",
]);

export const TOOLS: Readonly<Record<ToolName, Tool>> = {
  glab: {
    before: [],
    check: ["api", "user"],
    env: {
      API_PROTOCOL: "http",
      GITLAB_API_HOST: HOST,
      GITLAB_HOST: HOST,
      GITLAB_TOKEN: PLACEHOLDER,
      GLAB_CHECK_UPDATE: "false",
      GLAB_SEND_TELEMETRY: "false",
    },
    files: {},
    // GraphQL is not under what it may reach: it can rename any field, so a credential in its
    // answer could not be told by its name.
    holdsCredentials: (segments) => gitlabCredentials(withoutNames(segments)),
    at: (pathname) => {
      const raw = after("/api/v4/", pathname);
      return raw === undefined
        ? undefined
        : { params: { raw }, template: "gitlab" };
    },
    service: "gitlab",
    serviceName: "GitLab",
  },
  npm: {
    before: [],
    check: ["whoami"],
    env: { npm_config_update_notifier: "false" },
    files: {
      ".npmrc": `registry=${ADDRESS}/\n//${HOST}/:_authToken=${PLACEHOLDER}\n`,
    },
    commands: [
      "access",
      "deprecate",
      "dist-tag",
      "org",
      "outdated",
      "owner",
      "ping",
      "profile",
      "search",
      "team",
      "undeprecate",
      "view",
      "whoami",
    ],
    holdsCredentials: anyOf(["login", "token", "tokens"]),
    at: (pathname) => {
      const raw = after("/-/", pathname);
      if (raw !== undefined) {
        return { params: { raw }, template: "npm" };
      }
      // Anything else is a package by its name, whose own slash npm sends encoded.
      const name = after("/", pathname);
      return name === undefined || name.includes("/")
        ? undefined
        : { params: { name: decoded(name) }, template: "package" };
    },
    service: "npm",
    serviceName: "npm",
  },
  pscale: {
    before: [],
    check: ["org", "list", "--format", "json"],
    env: {
      PLANETSCALE_API_URL: ADDRESS,
      PLANETSCALE_SERVICE_TOKEN: `pscale_tkn_${PLACEHOLDER}`,
      PLANETSCALE_SERVICE_TOKEN_ID: PLACEHOLDER,
    },
    files: {},
    holdsCredentials: anyOf([
      "credentials",
      "oauth-applications",
      "passwords",
      "roles",
      "service-tokens",
      "token",
      "tokens",
      "webhooks",
    ]),
    at: (pathname) => {
      const raw = after("/v1/", pathname);
      return raw === undefined
        ? undefined
        : { params: { raw }, template: "planetscale" };
    },
    service: "planetscale",
    serviceName: "PlanetScale",
  },
  vercel: {
    before: ["--global-config", "/work/.vercel-global"],
    check: ["whoami"],
    env: { VERCEL_TELEMETRY_DISABLED: "1", VERCEL_TOKEN: PLACEHOLDER },
    files: { ".vercel-global/config.json": JSON.stringify({ api: ADDRESS }) },
    holdsCredentials: anyOf([
      "credentials",
      "oauth",
      "pull",
      "secrets",
      "sso",
      "token",
      "tokens",
      "webhooks",
    ]),
    // Vercel numbers each address by itself, so no part of it is the same everywhere.
    at: (pathname) => {
      const all = after("/", pathname);
      return all === undefined || /%2f/iu.test(all)
        ? undefined
        : { params: { all: decoded(all) }, template: "vercel" };
    },
    service: "vercel",
    serviceName: "Vercel",
  },
};
