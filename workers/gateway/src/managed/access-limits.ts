import { BlockList, isIP, SocketAddress } from "node:net";

import type { HandoverPath } from "managed-contract/routes";

const addressOf = (ip: string) => {
  if (isIP(ip) === 4) {
    return ip;
  }
  if (isIP(ip) !== 6 || ip.includes("%")) {
    return;
  }
  const { address } = new SocketAddress({ address: ip, family: "ipv6" });
  return address.startsWith("::ffff:") ? address.slice(7) : address;
};

export const peerPolicy = (env: NodeJS.ProcessEnv) => {
  const trusted = env.GATEWAY_MANAGED_TRUSTED_HOP;
  const hop = trusted === undefined ? undefined : addressOf(trusted);
  if (trusted !== undefined && hop === undefined) {
    throw new Error("Invalid managed trusted hop");
  }
  const hosts = new BlockList();
  const range = env.GATEWAY_MANAGED_HOST_IPV6_RANGE;
  if (range !== undefined) {
    const [address, prefix, ...extra] = range.split("/");
    if (
      address === undefined ||
      isIP(address) !== 6 ||
      address.includes("%") ||
      prefix === undefined ||
      !/^[1-9]\d{0,2}$/u.test(prefix) ||
      Number(prefix) > 128 ||
      extra.length > 0
    ) {
      throw new Error("Invalid managed IPv6 host range");
    }
    hosts.addSubnet(address, Number(prefix), "ipv6");
  }
  return (remote: string, forwarded: string | undefined) => {
    const peer = addressOf(remote);
    const address =
      peer !== undefined && peer === hop && forwarded !== undefined
        ? (addressOf(forwarded.split(",").at(-1)?.trim() ?? "") ?? peer)
        : peer;
    if (address === undefined || isIP(address) === 4) {
      return { key: address ?? "unknown", range: undefined };
    }
    // SocketAddress returns the canonical spelling. Fill the elided
    // groups before taking the first 48 or 64 bits.
    const [left = "", right = ""] = address.split("::");
    const start = left ? left.split(":") : [];
    const end = right ? right.split(":") : [];
    const groups = [
      ...start,
      ...Array.from({ length: 8 - start.length - end.length }, () => "0"),
      ...end,
    ];
    return {
      key: hosts.check(address, "ipv6")
        ? address
        : `${groups.slice(0, 4).join(":")}::/64`,
      range: `${groups.slice(0, 3).join(":")}::/48`,
    };
  };
};

type Peer = ReturnType<ReturnType<typeof peerPolicy>>;
interface Bucket {
  at: number;
  tokens: number;
}

const consume = (bucket: Bucket, now: number, rate: number, burst: number) => {
  bucket.tokens = Math.min(
    burst,
    bucket.tokens + ((now - bucket.at) * rate) / 60_000
  );
  bucket.at = now;
  if (bucket.tokens < 1) {
    return false;
  }
  bucket.tokens -= 1;
  return true;
};

const counters = () => ({
  buckets: new Map<string, Bucket>(),
  denied: new Array<number>(),
});

export const accessLimits = (now = () => performance.now()) => {
  const peers = new Map<string, ReturnType<typeof counters>>();
  // Never evict a live slot when a peer's rate counters age out.
  const slots = new Map<string, number>();
  let total = 0;
  const get = (key: string) => {
    const entry = peers.get(key) ?? counters();
    peers.delete(key);
    if (peers.size >= 10_000) {
      const oldest = peers.keys().next().value;
      if (oldest !== undefined) {
        peers.delete(oldest);
      }
    }
    peers.set(key, entry);
    return entry;
  };
  const take = (key: string, kind: string, rate: number, burst: number) => {
    const { buckets } = get(key);
    const time = now();
    const bucket = buckets.get(kind) ?? { at: time, tokens: burst };
    buckets.set(kind, bucket);
    return consume(bucket, time, rate, burst);
  };
  const blocked = (key: string) => {
    const { denied } = get(key);
    const since = now() - 60_000;
    return denied.length >= 10 && (denied[0] ?? 0) > since;
  };
  return {
    get size() {
      return peers.size;
    },
    allow(peer: Peer, path: HandoverPath) {
      if (path === "/access/v1/device/poll") {
        return take(peer.key, path, 20, 5);
      }
      if (path === "/access/v1/admin/start") {
        return (
          take(peer.key, path, 6, 3) &&
          (peer.range === undefined || take(peer.range, path, 30, 10))
        );
      }
      if (
        path === "/access/v1/device/start" ||
        path === "/access/v1/admin/complete"
      ) {
        return take(peer.key, path, 6, 3);
      }
      return !blocked(peer.key) && take(peer.key, "verified", 60, 20);
    },
    denied(peer: Peer) {
      const { denied } = get(peer.key);
      denied.push(now());
      if (denied.length > 10) {
        denied.shift();
      }
    },
    acquire(peer: Peer) {
      const count = slots.get(peer.key) ?? 0;
      if (total >= 32 || count >= 4) {
        return;
      }
      slots.set(peer.key, count + 1);
      total += 1;
      let released = false;
      return () => {
        if (released) {
          return;
        }
        released = true;
        total -= 1;
        const left = (slots.get(peer.key) ?? 1) - 1;
        if (left === 0) {
          slots.delete(peer.key);
        } else {
          slots.set(peer.key, left);
        }
      };
    },
  };
};
