// The settings functions: each one Gmail method, Google's answer passed on.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings
import { Schema } from "effect";

import { ME } from "./google.ts";
import {
  AutoForwarding,
  ForwardingAddress,
  getAutoForwarding,
  getForwardingAddress,
  getImap,
  getLanguage,
  getPop,
  getVacation,
  Imap,
  Language,
  listForwardingAddresses,
  Pop,
  updateImap,
  updateLanguage,
  updatePop,
  updateVacation,
  Vacation,
} from "./preference-contracts.ts";
import { asIs, pathOf, thin } from "./thin.ts";

const SETTINGS = `${ME}/settings`;

const get = (path: string) => () => ({
  method: "GET" as const,
  path: `${SETTINGS}/${path}`,
});

// Every field but the account goes to Gmail, which replaces the setting with it.
const put =
  (path: string) =>
  ({ account: _, ...body }: { readonly account?: string | undefined }) => ({
    body,
    method: "PUT" as const,
    path: `${SETTINGS}/${path}`,
  });

export const preferenceFunctions = [
  thin(getAutoForwarding, get("autoForwarding"), AutoForwarding, asIs),
  thin(getImap, get("imap"), Imap, asIs),
  thin(updateImap, put("imap"), Imap, asIs),
  thin(getPop, get("pop"), Pop, asIs),
  thin(updatePop, put("pop"), Pop, asIs),
  thin(getLanguage, get("language"), Language, asIs),
  thin(updateLanguage, put("language"), Language, asIs),
  thin(getVacation, get("vacation"), Vacation, asIs),
  thin(updateVacation, put("vacation"), Vacation, asIs),
  thin(
    listForwardingAddresses,
    get("forwardingAddresses"),
    Schema.Struct({
      forwardingAddresses: Schema.optionalKey(Schema.Array(ForwardingAddress)),
    }),
    (list) => ({ forwardingAddresses: list.forwardingAddresses ?? [] })
  ),
  thin(
    getForwardingAddress,
    ({ forwardingEmail }) => ({
      method: "GET",
      path: `${SETTINGS}/forwardingAddresses/${pathOf(forwardingEmail)}`,
    }),
    ForwardingAddress,
    asIs
  ),
] as const;
