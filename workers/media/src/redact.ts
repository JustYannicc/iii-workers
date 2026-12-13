// What of a link or a stored file goes on a wide event: a link's host and a short hash of the whole
// of it, a file's hash alone. A link can itself be private (a signed link, an address with a token
// in it), as can a file's name, so the rest stays out; the hash still tells two jobs on one subject
// apart from jobs on two. The reader keeps links off its events the same way.
import { createHash } from "node:crypto";

export const onLogs = (address: string): string => {
  const hash = createHash("sha256").update(address).digest("hex").slice(0, 12);
  return URL.canParse(address)
    ? `${new URL(address).host} #${hash}`
    : `#${hash}`;
};
