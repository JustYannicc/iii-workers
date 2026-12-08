// Send-as addresses and S/MIME certificates: each one Gmail method.
import { Schema } from "effect";

import { ME } from "./google.ts";
import {
  deleteSmime,
  getSendAs,
  getSmime,
  insertSmime,
  listSendAs,
  listSmime,
  SendAs,
  setDefaultSmime,
  SmimeInfo,
  updateSendAs,
} from "./send-as-contracts.ts";
import { asIs, pathOf, thin } from "./thin.ts";

const aliasPath = (address: string) =>
  `${ME}/settings/sendAs/${pathOf(address)}`;
const smimePath = (address: string, id?: string) =>
  `${aliasPath(address)}/smimeInfo${id === undefined ? "" : `/${pathOf(id)}`}`;

export const sendAsFunctions = [
  thin(
    listSendAs,
    () => ({ method: "GET", path: `${ME}/settings/sendAs` }),
    Schema.Struct({ sendAs: Schema.optionalKey(Schema.Array(SendAs)) }),
    (list) => ({ sendAs: list.sendAs ?? [] })
  ),
  thin(
    getSendAs,
    ({ sendAsEmail }) => ({ method: "GET", path: aliasPath(sendAsEmail) }),
    SendAs,
    asIs
  ),
  thin(
    updateSendAs,
    ({ account: _, sendAsEmail, ...body }) => ({
      body,
      method: "PATCH",
      path: aliasPath(sendAsEmail),
    }),
    SendAs,
    asIs
  ),
  thin(
    listSmime,
    ({ sendAsEmail }) => ({ method: "GET", path: smimePath(sendAsEmail) }),
    Schema.Struct({ smimeInfo: Schema.optionalKey(Schema.Array(SmimeInfo)) }),
    (list) => ({ smimeInfo: list.smimeInfo ?? [] })
  ),
  thin(
    getSmime,
    ({ id, sendAsEmail }) => ({
      method: "GET",
      path: smimePath(sendAsEmail, id),
    }),
    SmimeInfo,
    asIs
  ),
  thin(
    insertSmime,
    ({ account: _, sendAsEmail, ...body }) => ({
      body,
      method: "POST",
      path: smimePath(sendAsEmail),
    }),
    SmimeInfo,
    asIs
  ),
  thin(
    deleteSmime,
    ({ id, sendAsEmail }) => ({
      method: "DELETE",
      path: smimePath(sendAsEmail, id),
    }),
    Schema.Unknown,
    (_, { id }) => ({ id })
  ),
  thin(
    setDefaultSmime,
    ({ id, sendAsEmail }) => ({
      method: "POST",
      path: `${smimePath(sendAsEmail, id)}/setDefault`,
    }),
    Schema.Unknown,
    (_, { id }) => ({ id })
  ),
] as const;
