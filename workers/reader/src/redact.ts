// What of a link goes on a wide event: its host and a short hash of the whole of it. A link can
// itself be private (a signed link, a document's address with a token in it), so its path and
// query stay out; the hash still tells two reads of one link apart from reads of two.
import { createHash } from "node:crypto";

export const onLogs = (address: string): string => {
  const hash = createHash("sha256").update(address).digest("hex").slice(0, 12);
  return URL.canParse(address)
    ? `${new URL(address).host} #${hash}`
    : `#${hash}`;
};
