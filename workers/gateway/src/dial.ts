// How a request for the proxy leaves this worker: to its address, or through the Unix socket of a door
// that stands in front of it (GATEWAY_INSTANCES, `trafficSocket`). Every connection for model traffic
// asks here, so none of them goes past that door.
import type { Target } from "./relay.ts";

/** The header such a door knows the gateway by. No caller's own one is passed on (upstream-request.ts). */
export const DOOR_HEADER = "x-model-proxy-door";

/** The part of a `node:http` request that says where it connects. */
export const dial = ({ door, url }: Pick<Target, "door" | "url">) =>
  door === undefined
    ? {
        hostname: url.hostname,
        port: url.port === "" ? undefined : Number(url.port),
      }
    : { socketPath: door.path };

/** What the door wants to see beside the caller's own headers, as a raw list. */
export const doorHeaders = ({ door }: Pick<Target, "door">) =>
  door?.key === undefined ? [] : [DOOR_HEADER, door.key];
