// The proxy names accounts in a response header beside its inventory. They are
// passed on by position in the accounts file, never by name.
import type { ExpectedSlot } from "./client.ts";

const entry = /^(?<account>[a-z][a-z0-9-]{0,47})=(?<detail>[a-z0-9_,]+)$/u;

/** Undefined for a header that is missing or not entirely understood. */
export const readNamed = <A extends object>(
  raw: string | null,
  slots: readonly ExpectedSlot[],
  read: (detail: string) => A | undefined
):
  | readonly (A & {
      readonly position: number;
      readonly provider: string;
    })[]
  | undefined => {
  const [version, ...parts] = raw?.split(";") ?? [];
  if (version !== "v1" || parts.length > slots.length) {
    return;
  }
  const found = new Map<number, A & { position: number; provider: string }>();
  for (const part of parts) {
    const { account, detail = "" } = entry.exec(part)?.groups ?? {};
    const index = slots.findIndex((slot) => slot.account === account);
    const slot = slots[index];
    const known = read(detail);
    if (!slot || !known || found.has(index)) {
      return;
    }
    found.set(index, {
      ...known,
      position: index + 1,
      provider: slot.provider,
    });
  }
  return [...found.values()];
};
