// The podman arguments that may appear beside the network, each whole: anything else (a flag
// that takes the next argument as its value, a pod, a host entry) is not recognised.
const BESIDE = /^(?:--no-hosts|--http-proxy=false|--dns=[\w.:]+)$/u;

/** What was read, or why it is not recognised. */
export type Read<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly why: string };

const why = (reason: string): Read<never> => ({ ok: false, why: reason });

/** The network the arguments set, given once as `--network=X` or `--net=X`, or why not. */
export const networkOf = (
  args: readonly string[],
  field: string
): Read<string | null> => {
  let network: string | null = null;
  for (const arg of args) {
    const joined = /^--(?:network|net)=(?<value>.*)$/u.exec(arg);
    if (joined) {
      if (network !== null) {
        return why("the network is given more than once");
      }
      network = joined.groups?.value ?? "";
    } else if (!BESIDE.test(arg)) {
      return why(`${field} holds ${arg}, which is not recognised here`);
    }
  }
  return { ok: true, value: network };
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
  worker: string,
  args: readonly string[]
): Read<readonly string[]> => {
  const field = `${worker.toUpperCase()}_CONTAINER_ARGS`;
  const set = networkOf(
    args.filter((arg) => !arg.startsWith("--pod")),
    field
  );
  const pod = args.find((arg) => arg.startsWith("--pod"));
  if (pod !== undefined) {
    return why(
      `${field} holds ${pod}: a pod shares one network among its containers, and the ${worker} tools have none of their own now, so no job starts with it`
    );
  }
  if (!set.ok) {
    return why(
      `${set.why}: ${field} gives the ${worker} guard's container its network, and holds only --network=…, --no-hosts, --dns=… and --http-proxy=false now, so no job starts with it`
    );
  }
  const network = set.value ?? "";
  // Podman reads the mode before a `:` or `,`: `host:x` and `host,other` are the host's network too.
  const mode = /^(?<mode>[^:,]*)/u.exec(network)?.groups?.mode ?? "";
  if (mode === "host" || mode === "container" || mode === "ns") {
    return why(
      `${field} gives --network=${network}, which would share the network of ${mode === "host" ? "this host" : "another container or namespace"} with the ${worker} guard, so no job starts with it`
    );
  }
  return { ok: true, value: args };
};
