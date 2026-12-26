// Each tool as this worker runs it: whose account it uses, how it is pointed at the way out inside
// its container, and the read that shows it works. What it may ask for is in open.ts.
import { SERVICE_NAMES } from "./contracts.ts";
import type { ToolName } from "./contracts.ts";

/** Where a tool finds its service: container/inside.ts puts the host and port it listens at here. */
const HOST = "{here}";
const ADDRESS = `http://${HOST}`;

/** What a tool holds in place of a sign-in. It opens nothing. Vercel takes no dash in one. */
const PLACEHOLDER = "placeholderNotASignIn";

/** Where at a service a tool's requests go: all that connect records of an address. */
export const TEMPLATES = {
  // A file, which GitLab may keep at another host. Connect hands it on as it is when it is asked for
  // by this very template, the one gitlab's description names; by any other it is read as an answer.
  file: "/api/v4/projects/{project}/repository/files/{path}/raw",
  gitlab: "/api/v4/{+raw}",
  npm: "/-/{+raw}",
  package: "/{name}",
  planetscale: "/v1/{+raw}",
  vercel: "/{all*}",
} as const;

export interface Place {
  /** The address under the service's API, each part decoded: what src/open.ts lists. */
  readonly parts: readonly string[];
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

const partsOf = (path: string) => path.split("/").map(decoded);

/** GitLab's `projects/<project>/repository/files/<path>/raw`, its parts decoded. */
const fileOf = (parts: readonly string[]) => {
  const [projects, project = "", repository, files, path = "", raw, ...rest] =
    parts;
  return projects === "projects" &&
    repository === "repository" &&
    files === "files" &&
    raw === "raw" &&
    rest.length === 0 &&
    project !== "" &&
    path !== ""
    ? { path, project }
    : undefined;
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
  /**
   * Where a request of the tool goes at its service: a template and its
   * values. None for an address outside the part of the service the tool may reach.
   */
  readonly at: (pathname: string) => Place | undefined;
  /** The service in connect whose accounts it uses, and its name for a person. */
  readonly service: string;
  readonly serviceName: string;
}

/** A package's name, with its scope or without. */
const PACKAGE = /^(?:@[\w.~-]+\/)?\w[\w.~-]*$/u;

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
    at: (pathname) => {
      const raw = after("/api/v4/", pathname);
      const parts = partsOf(raw ?? "");
      // A number with a path behind an encoded slash is nobody's project: read on, it is an address.
      if (
        raw === undefined ||
        /^(?:projects|groups)\/\d+\//u.test(parts.slice(0, 2).join("/"))
      ) {
        return;
      }
      const file = fileOf(parts);
      return file === undefined
        ? { params: { raw }, parts, template: "gitlab" }
        : { params: file, parts, template: "file" };
    },
    service: "gitlab",
    serviceName: SERVICE_NAMES.glab,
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
      "ping",
      "profile",
      "search",
      "team",
      "undeprecate",
      "view",
      "whoami",
    ],
    at: (pathname) => {
      const raw = after("/-/", pathname);
      if (raw !== undefined) {
        return {
          params: { raw },
          parts: ["-", ...partsOf(raw)],
          template: "npm",
        };
      }
      // Anything else is a package by its name, whose own slash npm sends encoded.
      const name = after("/", pathname);
      return name === undefined || !PACKAGE.test(decoded(name))
        ? undefined
        : {
            params: { name: decoded(name) },
            parts: [decoded(name)],
            template: "package",
          };
    },
    service: "npm",
    serviceName: SERVICE_NAMES.npm,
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
    at: (pathname) => {
      const raw = after("/v1/", pathname);
      return raw === undefined
        ? undefined
        : { params: { raw }, parts: partsOf(raw), template: "planetscale" };
    },
    service: "planetscale",
    serviceName: SERVICE_NAMES.pscale,
  },
  vercel: {
    before: ["--global-config", "/work/.vercel-global"],
    check: ["whoami"],
    env: { VERCEL_TELEMETRY_DISABLED: "1", VERCEL_TOKEN: PLACEHOLDER },
    files: { ".vercel-global/config.json": JSON.stringify({ api: ADDRESS }) },
    // Vercel numbers each address by itself, so no part of it is the same everywhere.
    at: (pathname) => {
      const all = after("/", pathname);
      return all === undefined || /%2f/iu.test(all)
        ? undefined
        : {
            params: { all: decoded(all) },
            parts: partsOf(all.replace(/^(?:v\d+\/)?(?:now\/)?/u, "")),
            template: "vercel",
          };
    },
    service: "vercel",
    serviceName: SERVICE_NAMES.vercel,
  },
};
