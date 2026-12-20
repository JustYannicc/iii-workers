import { Schema } from "effect";

import { TeamConfigInvalidError } from "./config-error.ts";

const slotName = /^[a-z][a-z0-9-]{0,47}$/u;
const slotSchema = Schema.Struct({
  provider: Schema.NonEmptyString,
  service: Schema.optionalKey(Schema.Boolean),
  inactive: Schema.optionalKey(Schema.Boolean),
  account: Schema.String.check(Schema.isPattern(slotName)),
});
export type Slot = typeof slotSchema.Type;

const decodeList = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.Unknown))
);
const isSlot = Schema.is(slotSchema);
const isNamed = Schema.is(
  Schema.Struct({ account: Schema.String.check(Schema.isPattern(slotName)) })
);

const refuse = (index: number, account: string | undefined, what: string) =>
  new TeamConfigInvalidError(
    `POOL_ACCOUNTS_FILE: ${account === undefined ? `slot ${index + 1}` : `slot "${account}"`}: ${what}`
  );

/** Parse POOL_ACCOUNTS_FILE's text into slots, naming the first problem. */
export const parseAccounts = (text: string): readonly Slot[] => {
  let list: readonly unknown[];
  try {
    list = decodeList(text);
  } catch {
    throw new TeamConfigInvalidError("POOL_ACCOUNTS_FILE must be a JSON array");
  }
  if (list.length === 0) {
    throw new TeamConfigInvalidError("POOL_ACCOUNTS_FILE lists no slots");
  }
  const slots: Slot[] = [];
  const seen = new Set<string>();
  for (const [index, item] of list.entries()) {
    if (!isNamed(item)) {
      throw refuse(
        index,
        undefined,
        "account must be a lowercase letter followed by up to 47 lowercase letters, digits or hyphens"
      );
    }
    const { account } = item;
    if (!isSlot(item)) {
      throw refuse(
        index,
        account,
        "needs a provider, and service and inactive must be true or false"
      );
    }
    if (seen.has(account)) {
      throw refuse(index, account, "account appears more than once");
    }
    seen.add(account);
    if ((item.provider === "gemini-api") !== (item.service === true)) {
      throw refuse(
        index,
        account,
        "a gemini-api slot must be a service slot, and only it"
      );
    }
    if (item.inactive === true && item.service !== true) {
      throw refuse(index, account, "only a service slot can be inactive");
    }
    slots.push(item);
  }
  return slots;
};
