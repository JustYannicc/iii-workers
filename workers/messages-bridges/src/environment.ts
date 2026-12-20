// What belongs to the machine the worker runs on, from its environment, never from a setting: the
// homeserver, the worker's own Matrix account, which secret holds its token, and each bridge's
// provisioning address and which secret holds its shared secret. A caller of configuration::set
// could change a setting, and with it where a token is sent; nobody but whoever starts the worker
// changes its environment. Only loopback http is taken: the homeserver and the bridges run on this
// machine, so a token never crosses a network, and anything else is refused at start.

/** A bridge of one network, as MESSAGES_BRIDGES_NETWORKS names it. */
export interface Bridge {
  /** The network, as the bridge's portal rooms name it in their bridge info (`whatsapp`). */
  readonly network: string;
  /** Its provisioning API, `http://127.0.0.1:<port>`, without a trailing slash. */
  readonly url: string;
  /** Where its provisioning shared secret is kept, `secret://NAME`. */
  readonly secret: string;
}

export interface MachineEnvironment {
  /** The homeserver, `http://127.0.0.1:<port>`, without a trailing slash. */
  readonly homeserver: string;
  /** The worker's own Matrix account, `@iii:<server name>`. */
  readonly user: string;
  /** Where its access token is kept, `secret://NAME`. */
  readonly token: string;
  readonly bridges: readonly Bridge[];
  /** Why this machine cannot reach any network, when its environment is incomplete. */
  readonly unset?: string;
}

/**
 * A `secret://NAME` reference as web-sessions takes one for a hand-over's bearer (a letter or `_`
 * first, then up to 127 of letters, digits, `_`, `.` and `-`; workers/web-sessions/src/hand-over.ts,
 * `secretValue`), so a bridge whose secret it would refuse is refused here, where it is named.
 */
const SECRET = /^secret:\/\/[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u;
const USER = /^@[a-z0-9._=/+-]+:[A-Za-z0-9.-]+(?::\d+)?$/u;
const NETWORK = /^[a-z][a-z0-9-]{0,30}$/u;
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

/** Why `value` is not a loopback http address, or none: what to write instead. */
const loopbackProblem = (name: string, value: string): string | undefined => {
  if (!URL.canParse(value)) {
    return `${name} is not an address: give http://127.0.0.1:<port>`;
  }
  const url = new URL(value);
  const problems = [
    [
      url.protocol !== "http:",
      "is not http: the homeserver and bridges run on this machine, reached over loopback http only",
    ],
    [
      !LOOPBACK.has(url.hostname),
      "is not a loopback address: a token is sent there, so only 127.0.0.1, [::1] or localhost is taken",
    ],
    [
      url.username !== "" || url.password !== "",
      "has a user or password in it: give the address alone",
    ],
    [
      url.search !== "" || url.hash !== "",
      "has a query or fragment: give the address alone",
    ],
  ] as const;
  const found = problems.find(([wrong]) => wrong);
  return found === undefined ? undefined : `${name} ${found[1]}`;
};

const trimmed = (value: string) => value.replace(/\/+$/u, "");

/** One MESSAGES_BRIDGES_NETWORKS entry, `network|url|secret://NAME`, or why it is not one. */
const bridgeOf = (
  entry: string
): { readonly bridge: Bridge } | { readonly problem: string } => {
  const parts = entry.split("|");
  const [network = "", url = "", secret = ""] = parts;
  const at = `MESSAGES_BRIDGES_NETWORKS entry ${JSON.stringify(network)}`;
  if (parts.length !== 3) {
    return {
      problem:
        "MESSAGES_BRIDGES_NETWORKS has an entry that is not network|provisioning-url|secret://NAME",
    };
  }
  if (!NETWORK.test(network)) {
    return {
      problem: `${at} names no network: lowercase letters, digits and dashes, such as whatsapp`,
    };
  }
  const problem = loopbackProblem(`${at}'s address`, url);
  if (problem !== undefined) {
    return { problem };
  }
  if (!SECRET.test(secret)) {
    return {
      problem: `${at}'s shared secret is not secret://NAME: the secret itself never goes in the environment`,
    };
  }
  return { bridge: { network, secret, url: trimmed(url) } };
};

/** The machine as the environment describes it, or every reason it does not. */
export const readMachine = (
  env: Readonly<Record<string, string | undefined>>
):
  | { readonly machine: MachineEnvironment }
  | { readonly problems: readonly string[] } => {
  const problems: string[] = [];
  const homeserver = env.MESSAGES_BRIDGES_URL ?? "";
  const user = env.MESSAGES_BRIDGES_USER ?? "";
  const token = env.MESSAGES_BRIDGES_TOKEN ?? "";
  const listed = (env.MESSAGES_BRIDGES_NETWORKS ?? "")
    .split(/\s+/u)
    .filter((each) => each !== "");
  if (homeserver === "") {
    problems.push(
      "MESSAGES_BRIDGES_URL is not set: give the homeserver, http://127.0.0.1:<port>"
    );
  } else {
    const problem = loopbackProblem("MESSAGES_BRIDGES_URL", homeserver);
    if (problem !== undefined) {
      problems.push(problem);
    }
  }
  if (!USER.test(user)) {
    problems.push(
      "MESSAGES_BRIDGES_USER is not an account id: give the worker's own account, such as @iii:<server name>"
    );
  }
  if (!SECRET.test(token)) {
    problems.push(
      "MESSAGES_BRIDGES_TOKEN is not secret://NAME: keep the account's access token in iii's secrets and name it here"
    );
  }
  if (listed.length === 0) {
    problems.push(
      "MESSAGES_BRIDGES_NETWORKS is empty: name each bridge as network|provisioning-url|secret://NAME"
    );
  }
  const bridges: Bridge[] = [];
  for (const entry of listed) {
    const read = bridgeOf(entry);
    if ("problem" in read) {
      problems.push(read.problem);
    } else if (bridges.some((each) => each.network === read.bridge.network)) {
      problems.push(
        `MESSAGES_BRIDGES_NETWORKS names ${read.bridge.network} twice: one bridge per network`
      );
    } else {
      bridges.push(read.bridge);
    }
  }
  return problems.length > 0
    ? { problems }
    : { machine: { bridges, homeserver: trimmed(homeserver), token, user } };
};

/**
 * The machine from this process's environment. One that is incomplete still starts, so the worker
 * registers its functions and installs anywhere; every call that would reach a network then
 * refuses, saying the worker is not set up here, and `problems` say why for whoever runs it.
 */
export const machineFromEnvironment = (
  env: Readonly<Record<string, string | undefined>> = process.env
):
  | { readonly machine: MachineEnvironment }
  | {
      readonly machine: MachineEnvironment;
      readonly problems: readonly string[];
    } => {
  const read = readMachine(env);
  if ("problems" in read) {
    return {
      machine: {
        bridges: [],
        homeserver: "",
        token: "",
        unset:
          "messages-bridges is not set up on this machine: its environment does not name the bridges it reaches",
        user: "",
      },
      problems: read.problems,
    };
  }
  return read;
};
