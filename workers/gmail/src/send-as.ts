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
import { service, SMIME_PATH } from "./service.ts";
import { asIs, thin } from "./thin.ts";

const ALIAS = `${ME}/settings/sendAs/{sendAsEmail}`;
const SMIME = `${ALIAS}/smimeInfo`;
const ONE_SMIME = `${SMIME}/{id}`;

export const sendAsFunctions = [
  thin(
    listSendAs,
    () => ({ method: "GET", path: `${ME}/settings/sendAs` }),
    Schema.Struct({ sendAs: Schema.optionalKey(Schema.Array(SendAs)) }),
    (list) => ({ sendAs: list.sendAs ?? [] })
  ),
  thin(
    getSendAs,
    ({ sendAsEmail }) => ({
      method: "GET",
      params: { sendAsEmail },
      path: ALIAS,
    }),
    SendAs,
    asIs
  ),
  thin(
    listSmime,
    ({ sendAsEmail }) => ({
      method: "GET",
      params: { sendAsEmail },
      path: SMIME,
    }),
    Schema.Struct({ smimeInfo: Schema.optionalKey(Schema.Array(SmimeInfo)) }),
    (list) => ({ smimeInfo: list.smimeInfo ?? [] })
  ),
  thin(
    getSmime,
    ({ id, sendAsEmail }) => ({
      method: "GET",
      params: { id, sendAsEmail },
      path: ONE_SMIME,
    }),
    SmimeInfo,
    asIs
  ),
  thin(
    insertSmime,
    ({ key_has_password: password, sendAsEmail }) => ({
      // connect fills each {"$input"} with what the person gave; the values never come here.
      body:
        password === true
          ? {
              encryptedKeyPassword: { $input: "smime-key-password" },
              pkcs12: { $input: "smime-pkcs12" },
            }
          : { pkcs12: { $input: "smime-pkcs12" } },
      method: "POST",
      params: { sendAsEmail },
      path: SMIME_PATH,
    }),
    SmimeInfo,
    asIs
  ),
  thin(
    deleteSmime,
    ({ id, sendAsEmail }) => ({
      method: "DELETE",
      params: { id, sendAsEmail },
      path: ONE_SMIME,
    }),
    Schema.Unknown,
    (_, { id }) => ({ id })
  ),
  thin(
    setDefaultSmime,
    ({ id, sendAsEmail }) => ({
      method: "POST",
      params: { id, sendAsEmail },
      path: `${ONE_SMIME}/setDefault`,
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
        .send({
          account,
          method: "GET",
          params: { sendAsEmail },
          path: ALIAS,
        })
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
          params: { sendAsEmail },
          path: ALIAS,
        })
        .pipe(service.as(SendAs));
    })
);
