import { Schema } from "effect";

import { Namespace } from "./namespace.ts";

// Deployment inventory only. Neither an endpoint nor a secret belongs in a caller's request.
export const Relay = Schema.Union([
  Schema.Struct({
    namespace: Namespace,
    role: Schema.Literals(["protected-display", "phone-fallback"]),
    worker: Schema.Literal("adb"),
  }),
  Schema.Struct({
    namespace: Namespace,
    role: Schema.Literal("router"),
    worker: Schema.Literal("ssh"),
  }),
]);

const android = Schema.Literals([
  "android::screenshot",
  "android::ui",
  "android::install",
  "android::shell",
]);
const ssh = Schema.Literal("ssh::exec");
const operation = Schema.Union([android, ssh]);

export const RelayQuery = Schema.Struct({
  function: operation,
  namespace: Namespace,
});

const strict = { onExcessProperty: "error" } as const;
const inventory = Schema.decodeUnknownOption(Schema.Array(Relay), strict);
const query = Schema.decodeUnknownOption(RelayQuery, strict);

export const RelayAnswer = Schema.Union([
  Schema.Struct({
    reason: Schema.Literals(["invalid", "unavailable", "protected"]),
    state: Schema.Literal("refused"),
  }),
  Schema.Struct({
    function: android,
    namespace: Namespace,
    state: Schema.Literal("unbound"),
    worker: Schema.Literal("adb"),
  }),
  Schema.Struct({
    function: ssh,
    namespace: Namespace,
    state: Schema.Literal("unbound"),
    worker: Schema.Literal("ssh"),
  }),
]);

/** Describe the relay a capability would need. No result permits execution. */
export const describeRelay = (
  roster: Schema.Json,
  request: Schema.Json
): typeof RelayAnswer.Type => {
  const devices = inventory(roster);
  const asked = query(request);
  if (devices._tag === "None" || asked._tag === "None") {
    return { reason: "invalid", state: "refused" };
  }
  const { namespace, function: name } = asked.value;
  const matches = devices.value.filter(
    (device) => device.namespace === namespace
  );
  const [device] = matches;
  if (
    matches.length !== 1 ||
    device === undefined ||
    (device.worker === "ssh") !== (name === "ssh::exec")
  ) {
    return { reason: "unavailable", state: "refused" };
  }
  // A shell, an install or a UI action could change connectivity or restart the display.
  if (device.role === "protected-display" && name !== "android::screenshot") {
    return { reason: "protected", state: "refused" };
  }
  return name === "ssh::exec"
    ? { function: name, namespace, state: "unbound", worker: "ssh" }
    : { function: name, namespace, state: "unbound", worker: "adb" };
};
