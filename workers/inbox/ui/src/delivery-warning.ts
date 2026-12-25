import type { PhoneState } from "../../src/contracts.ts";

export interface PhoneAlertWarning {
  readonly title: string;
  readonly lines: readonly string[];
}

/** What the page says when notices did not reach the device, or nobody can tell. */
export const phoneAlertWarning = (
  status: PhoneState
): PhoneAlertWarning | undefined => {
  const action =
    "If a call is still waiting, open the approvals page on your phone.";
  if (status.state === "off") {
    return;
  }
  if (status.state === "unavailable") {
    return {
      title: "Phone alert status unavailable",
      lines: ["iii couldn't check whether alerts were sent.", action],
    };
  }

  const { pending, retrying, unknown, expired, storageFailure } = status;
  const total = pending + unknown + expired;
  if (total === 0 && !storageFailure) {
    return;
  }

  const lines: string[] = [];
  if (storageFailure) {
    lines.push("iii couldn't save or check some alerts. Some may be missing.");
  }
  // A storage error can leave stale counts. Avoid promising a retry in that case.
  const automatic = storageFailure ? 0 : retrying;
  if (automatic > 0) {
    lines.push(`${automatic} couldn't be sent yet. iii keeps trying.`);
  }
  if (pending > automatic) {
    lines.push(`${pending - automatic} couldn't be sent yet.`);
  }
  if (unknown > 0) {
    lines.push(`${unknown} may not have arrived.`);
  }
  if (expired > 0) {
    lines.push(`${expired} couldn't be sent within a day. iii stopped trying.`);
  }
  lines.push(action);

  let title =
    total === 1
      ? "An alert didn't reach your phone"
      : "Some alerts didn't reach your phone";
  if (total === 0) {
    title = "Phone alert records incomplete";
  } else if (total === unknown) {
    title =
      total === 1
        ? "A phone alert may not have arrived"
        : "Some phone alerts may not have arrived";
  }
  return { title, lines };
};
