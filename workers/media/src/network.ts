// MEDIA_CONTAINER_ARGS: the network of each job's guard container, the only one with a network.
// The tools' container has none and reaches out only through the guard (container/guard), which
// checks every connection. What the arguments may hold is read here, and whether the guard's
// network is held to the internet: a strict transcript, the one the reader asks for, starts only
// on a network recognised here.

// The podman arguments that may appear beside the network, each whole: anything else (a flag
// that takes the next argument as its value, a pod, a host entry) is not recognised.
const BESIDE = /^(?:--no-hosts|--http-proxy=false|--dns=[\w.:]+)$/u;

/** What was read, or why it is not recognised. */
export type Read<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly why: string };

const why = (reason: string): Read<never> => ({ ok: false, why: reason });

/** The network the arguments set, given once as `--network=X` or `--net=X`, or why not. */
const networkOf = (args: readonly string[]): Read<string | null> => {
  let network: string | null = null;
  for (const arg of args) {
    const joined = /^--(?:network|net)=(?<value>.*)$/u.exec(arg);
    if (joined) {
      if (network !== null) {
        return why("the network is given more than once");
      }
      network = joined.groups?.value ?? "";
    } else if (!BESIDE.test(arg)) {
      return why(
        `MEDIA_CONTAINER_ARGS holds ${arg}, which is not recognised here`
      );
    }
  }
  return { ok: true, value: network };
};

// pasta's options that may appear, and the values they may take: anything else (an option given
// as `--name=value`, an abbreviation, an address of the container's own, a mapping of the host's
// loopback, a forwarded port) is not recognised, and the network is not held.
const FLAGS = new Set(["--ipv4-only", "-4", "--no-map-gw"]);
const ONLY_NONE = new Set([
  "--map-guest-addr",
  "--map-host-loopback",
  "-T",
  "--tcp-ns",
  "-U",
  "--udp-ns",
  "-t",
  "--tcp-ports",
  "-u",
  "--udp-ports",
]);
const INTERFACE = new Set(["--outbound-if4", "--outbound-if6"]);

/** Names that look like interfaces leading elsewhere than the internet: loopback, tunnels, bridges. */
const INWARD =
  /^(?:lo|tailscale|wg|tun|tap|utun|zt|docker|podman|cni|br-|virbr|veth|nebula)/u;

interface Pasta {
  if4: string | null;
  if6: string | null;
  ipv4Only: boolean;
  guestAddrNone: boolean;
}

/** pasta's options as recognised, or why they are not. */
const readPasta = (list: string): Read<Pasta> => {
  const parts = list.split(",");
  const pasta: Pasta = {
    guestAddrNone: false,
    if4: null,
    if6: null,
    ipv4Only: false,
  };
  for (let at = 0; at < parts.length; at += 1) {
    const option = parts[at] ?? "";
    if (FLAGS.has(option)) {
      if (option !== "--no-map-gw") {
        pasta.ipv4Only = true;
      }
    } else if (ONLY_NONE.has(option)) {
      at += 1;
      if (parts[at] !== "none") {
        return why(`pasta's ${option} is not none`);
      }
      if (option === "--map-guest-addr") {
        pasta.guestAddrNone = true;
      }
    } else if (INTERFACE.has(option)) {
      at += 1;
      const name = parts[at] ?? "";
      if (name === "" || name.startsWith("-")) {
        return why(`pasta's ${option} names no interface`);
      }
      if (option === "--outbound-if4") {
        pasta.if4 = name;
      } else {
        pasta.if6 = name;
      }
    } else {
      return why(`pasta's option ${option} is not one recognised here`);
    }
  }
  return { ok: true, value: pasta };
};

/**
 * The arguments that give the guard's container its network, or why no job starts with them. They
 * were the tools' own before the guard had a container of its own, and each keeps its meaning or
 * is refused with a reason: a network (`--network=`/`--net=`, once) is the guard's, so the
 * connections it opens leave by it; `--no-hosts`, `--dns=` and `--http-proxy=false` go with it.
 * The host's network, another container's or namespace's, and a pod would share a network with
 * something else, so they are refused, as is every other argument: it would have changed the
 * tools' container, which now has no network and takes nothing from here.
 */
export const guardNetwork = (
  args: readonly string[]
): Read<readonly string[]> => {
  const set = networkOf(args.filter((arg) => !arg.startsWith("--pod")));
  const pod = args.find((arg) => arg.startsWith("--pod"));
  if (pod !== undefined) {
    return why(
      `MEDIA_CONTAINER_ARGS holds ${pod}: a pod shares one network among its containers, and the media tools have none of their own now, so no job starts with it`
    );
  }
  if (!set.ok) {
    return why(
      `${set.why}: MEDIA_CONTAINER_ARGS gives the media guard's container its network, and holds only --network=…, --no-hosts, --dns=… and --http-proxy=false now, so no job starts with it`
    );
  }
  const network = set.value ?? "";
  // Podman reads the mode before a `:` or `,`: `host:x` and `host,other` are the host's network too.
  const mode = /^(?<mode>[^:,]*)/u.exec(network)?.groups?.mode ?? "";
  if (mode === "host" || mode === "container" || mode === "ns") {
    return why(
      `MEDIA_CONTAINER_ARGS gives --network=${network}, which would share the network of ${mode === "host" ? "this host" : "another container or namespace"} with the media guard, so no job starts with it`
    );
  }
  return { ok: true, value: args };
};

/** The host's default route: unknown where there is no route table to read (not Linux). */
export type Route =
  | { readonly known: false }
  | { readonly known: true; readonly name: string | null };

const UNKNOWN: Route = { known: false };

/** Why an outbound interface does not lead to the internet alone, or null when it does. */
const notOutward = (name: string, route: Route) => {
  if (INWARD.test(name)) {
    return `pasta goes out through ${name}, a loopback, tunnel or bridge interface`;
  }
  if (!route.known) {
    return "there is no route table here to check pasta's interface against";
  }
  if (route.name === null) {
    return "the host has no default route to check pasta's interface against";
  }
  if (name !== route.name) {
    return `pasta goes out through ${name}, not ${route.name}, the interface of the default route`;
  }
  return null;
};

/**
 * Null when the guard's container's network is held to the internet; otherwise why not. Recognised: no
 * network at all (`none`), and Podman's `pasta` with only these options: bound to the outbound
 * interface (`--outbound-if4`, and `--ipv4-only` or `--outbound-if6`), that interface the default
 * route's (pasta is held only where there is a route table to check, and a default route in it)
 * and not named like a loopback, tunnel or bridge one, the host's address not mapped
 * into the container (`--map-guest-addr none`), and any of `--map-host-loopback`, `-T`, `-U`, `-t`,
 * `-u` only as `none`. The network is set once, as `--network=`, beside `--no-hosts`, `--dns=` and
 * `--http-proxy=false` only. Bound to that interface, the guard's container
 * cannot reach a tailnet or another container; machines on that interface's own network are the host
 * firewall's to close.
 */
export const notHeld = (
  args: readonly string[],
  route: Route = UNKNOWN
): string | null => {
  const set = networkOf(args);
  if (!set.ok) {
    return set.why;
  }
  const network = set.value;
  if (network === "none") {
    return null;
  }
  if (network === null || !network.startsWith("pasta:")) {
    return `its network is ${network ?? "Podman's default"}`;
  }
  const read = readPasta(network.slice("pasta:".length));
  if (!read.ok) {
    return read.why;
  }
  const pasta = read.value;
  if (pasta.if4 === null) {
    return "pasta is not bound to the outbound interface (--outbound-if4)";
  }
  if (!(pasta.ipv4Only || pasta.if6 !== null)) {
    return "pasta lets IPv6 out on any interface (add --ipv4-only or --outbound-if6)";
  }
  if (!pasta.guestAddrNone) {
    return "pasta maps the host's address into the container (add --map-guest-addr,none)";
  }
  return (
    notOutward(pasta.if4, route) ??
    (pasta.if6 === null ? null : notOutward(pasta.if6, route))
  );
};

/** The interface of the host's default IPv4 route, from Linux's route table, or null. */
export const defaultRouteOf = (table: string): string | null => {
  for (const line of table.split("\n").slice(1)) {
    // Iface, Destination, Gateway, Flags, RefCnt, Use, Metric, Mask, ...
    const fields = line.trim().split(/\s+/u);
    const name = fields[0] ?? "";
    if (name !== "" && fields[1] === "00000000" && fields[7] === "00000000") {
      return name;
    }
  }
  return null;
};
