// Send-as addresses and S/MIME certificates: each one Gmail method.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { ME } from "./google.ts";
import { NotOffered } from "./not-offered.ts";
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
import { service } from "./service.ts";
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

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs/update
// Addresses other than the primary "can only be updated by service account clients that have
// been delegated domain-wide authority", so those are refused before Gmail is asked.
export const updateSendAsLive = implement(
  updateSendAs,
  ({ account, sendAsEmail, ...change }) =>
    Effect.gen(function* update() {
      const alias = yield* service
        .send({ account, method: "GET", path: aliasPath(sendAsEmail) })
        .pipe(service.as(SendAs));
      if (alias.isPrimary !== true) {
        return yield* new NotOffered({
          capability: "Changing a send-as address other than the account's own",
          reason:
            "Google's API allows it only to a Workspace administrator's service account with domain-wide authority, never to a person's own sign-in.",
          route: "iii's browser worker driving Gmail's own settings page.",
        });
      }
      return yield* service
        .send({
          account,
          body: change,
          method: "PATCH",
          path: aliasPath(sendAsEmail),
        })
        .pipe(service.as(SendAs));
    })
);
