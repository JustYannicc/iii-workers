// From where the feeds open, for who lists them: the routes refuse by the same rule (src/routes.ts).
import { isPrivateHost } from "./access.ts";
import type { Reach } from "./contracts.ts";

/** From where an address made now opens, by the address the feeds are given (`privateAddress`). */
export const reachOf = (privateAddress: string): Reach => {
  if (privateAddress === "") {
    return "this_machine";
  }
  const [host = ""] = privateAddress.replace(/^https?:\/\//u, "").split("/");
  return isPrivateHost(host) ? "private_network" : "nowhere";
};
