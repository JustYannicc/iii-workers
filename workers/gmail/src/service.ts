// How Gmail signs people in and where its API lives. Gmail is one service of the Google suite:
// one Google sign-in serves Gmail, Drive and any other Google service a person turns on.
import { defineService, suites } from "connect/service";

const google = suites.google({
  base_url: "https://gmail.googleapis.com",
  id: "gmail",
  name: "Gmail",
  // gmail.modify: reading, labels, trash, drafts, sending a draft and listing the send-as
  // addresses; it cannot delete a message for good, which nothing here does. gmail.settings.basic:
  // creating and deleting filters, which gmail.modify does not cover. Adding a scope later makes
  // every account sign in again.
  // https://developers.google.com/workspace/gmail/api/auth/scopes
  scopes: [
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/gmail.settings.basic",
  ],
  // A client-side encryption key pair's kaclsData is its private key as the key service wrapped
  // it: connect blanks it in every answer about key pairs, so it never leaves connect.
  withhold: [
    {
      fields: ["kaclsData"],
      path: "/gmail/v1/users/*/settings/cse/keypairs",
    },
  ],
});

/** Where an S/MIME certificate is uploaded, as the request writes it. */
export const SMIME_PATH =
  "/gmail/v1/users/me/settings/sendAs/{sendAsEmail}/smimeInfo";

export const service = defineService({
  ...google,
  api: {
    ...google.api,
    // What only the person holds: given once on connect's Accounts page, put in the request by
    // connect, gone after the upload that carried it. No caller, and no function input, sees it.
    inputs: [
      {
        kind: "file",
        label: "Your S/MIME certificate and private key (.p12)",
        name: "smime-pkcs12",
        once: true,
        fills: [{ path: SMIME_PATH, pointers: ["/pkcs12"] }],
      },
      {
        kind: "text",
        label: "The password of that .p12 file, if it has one",
        name: "smime-key-password",
        once: true,
        fills: [{ path: SMIME_PATH, pointers: ["/encryptedKeyPassword"] }],
      },
    ],
  },
});
