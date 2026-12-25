import { SERVICES } from "service-logos/services";

import type { Notice } from "../../src/contracts.ts";

/** Workers whose name is not that of a service. */
const SENDERS = new Map([
  ["apps", "Automations"],
  ["certificate-renewal", "Certificate renewal"],
  ["connect", "Connections"],
  ["disk-warning", "Disk space"],
  ["gateway", "Models"],
]);

export const senderName = (from: string) =>
  SENDERS.get(from) ??
  Object.entries(SERVICES).find(([id]) => id === from)?.[1].title ??
  from;

/** Said only when a notice may not be on the phone. */
export const deviceNote = (device: Notice["device"]) => {
  if (device === "sent") {
    return;
  }
  return {
    failed: "Didn’t reach your phone",
    unsure: "May not have reached your phone",
    waiting: "Not on your phone yet",
  }[device];
};

/** Where a link leads, whatever its label says: an agent may have written that. */
export const linkHost = (link: string) => URL.parse(link)?.host ?? "";
