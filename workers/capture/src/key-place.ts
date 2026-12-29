// Whether devices sign in with keys of their own, from the environment: the machine's choice,
// never a setting, or every program on the engine could switch it.
import { BlockList, isIP } from "node:net";
import path from "node:path";

import { Effect } from "effect";

import { openKeyList } from "./key-list.ts";
import { ListenerFailed } from "./place.ts";

export interface KeyPlace {
  /** The listener's own address as devices know it. It is part of what they sign. */
  readonly address: string;
  /** Whose requests need no key: single tailnet addresses. */
  readonly exempt: BlockList;
  readonly file: string;
  /** Refuse requests without a key. */
  readonly required: boolean;
}

const misconfigured = (detail: string) =>
  Effect.fail(new ListenerFailed({ detail, reason: "misconfigured" }));

const isAddress = (address: string) =>
  URL.canParse(address) &&
  address.startsWith("https://") &&
  new URL(address).origin === address;

/** How devices sign in with keys, from the environment; `undefined` when they don't. */
export const keyPlace = (
  env: NodeJS.ProcessEnv
): Effect.Effect<KeyPlace | undefined, ListenerFailed> => {
  const read = (name: string) => env[name]?.trim() ?? "";
  const address = read("CAPTURE_KEY_ADDRESS");
  const file = read("CAPTURE_KEY_FILE");
  const required = read("CAPTURE_KEY_REQUIRED");
  const without = read("CAPTURE_KEY_EXEMPT");
  if (required !== "" && required !== "yes" && required !== "no") {
    return misconfigured("CAPTURE_KEY_REQUIRED must be yes or no");
  }
  if (address === "" && file === "") {
    return required === "yes" || without !== ""
      ? misconfigured(
          "CAPTURE_KEY_REQUIRED and CAPTURE_KEY_EXEMPT need CAPTURE_KEY_ADDRESS and CAPTURE_KEY_FILE"
        )
      : Effect.succeed(undefined);
  }
  if (!isAddress(address)) {
    return misconfigured(
      "CAPTURE_KEY_ADDRESS must be the listener's https address without a path, such as https://capture.example.com:8443"
    );
  }
  if (!path.isAbsolute(file) || path.resolve(file) !== file) {
    return misconfigured(
      "CAPTURE_KEY_FILE must be an absolute path without dot segments"
    );
  }
  const exempt = new BlockList();
  for (const one of without === "" ? [] : without.split(",")) {
    const family = isIP(one.trim());
    if (family === 0) {
      return misconfigured(
        "CAPTURE_KEY_EXEMPT must be single IP addresses, separated by commas"
      );
    }
    exempt.addAddress(one.trim(), family === 6 ? "ipv6" : "ipv4");
  }
  return Effect.succeed({
    address,
    exempt,
    file,
    required: required === "yes",
  });
};

/** Open the list of devices at `place`, or say what is wrong with its file. */
export const openList = (place: KeyPlace) =>
  Effect.try({
    catch: (error) =>
      new ListenerFailed({
        detail: `CAPTURE_KEY_FILE: ${error instanceof Error ? error.message : "unreadable"}`,
        reason: "misconfigured",
      }),
    try: () => openKeyList(place.file),
  });
