import { scim } from "./directory.ts";
import { invalidate } from "./keys.ts";
import type { Transaction } from "./keys.ts";

// Applies one SCIM request inside a directory transaction. The comparison that
// revokes credentials needs the groups as they were before the request, so they
// are copied first rather than relying on how SCIM stores its changes.
export const provision = (
  tx: Transaction,
  method: string,
  url: URL,
  input: Parameters<typeof scim>[3]
) => {
  const before = {
    users: tx.state.users,
    groups: structuredClone(tx.state.groups),
  };
  const { reply, target } = scim(tx.state, method, url, input);
  if (target !== undefined) {
    invalidate(tx, before);
    tx.audit.push({ actor: "directory", action: `scim.${method}`, target });
  }
  return reply;
};
