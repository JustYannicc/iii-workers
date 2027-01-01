// How Gmail signs people in and where its API lives. Gmail is one service of the Google suite:
// one Google sign-in serves Gmail, Drive and any other Google service a person turns on.
import { defineService, suites } from "connect/service";
import { googleTools } from "google-suite";

import { WITHOUT_TOOL } from "./without-tool.ts";

const google = suites.google({
  limits: {
    headers: [],
    published:
      "allows 6,000 units a minute for each person, and each request costs its own number of them",
  },
  about: "Read, sort, draft and send mail",
  base_url: "https://gmail.googleapis.com",
  id: "gmail",
  vendor_reads: [
    "gmail::messages::search",
    "gmail::threads::list",
    "gmail::messages::get",
  ],
  vendor_sites: ["mail.google.com"],
  name: "Gmail",
  // Everything Gmail offers a person's own sign-in, so an account signs in once and not again for
  // each function added later. mail.google.com: reading, labels, trash, drafts, sending, deleting
  // for good, and Gmail's IMAP and SMTP. gmail.settings.basic: creating and deleting filters and
  // the other settings, which mail.google.com does not cover.
  // https://developers.google.com/workspace/gmail/api/auth/scopes
  scopes: [
    "https://mail.google.com/",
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

/** Google's own Gmail tools the worker calls (tools.ts), each with what doing it twice means. */
export const TOOL_MARKS = {
  get_draft: "reads",
  get_message: "reads",
  get_thread: "reads",
  list_drafts: "reads",
  list_filters: "reads",
  list_labels: "reads",
  search_threads: "reads",
  send_message: "once",
} as const;

/** Where an S/MIME certificate is uploaded, as the request writes it. */
export const SMIME_PATH =
  "/gmail/v1/users/me/settings/sendAs/{sendAsEmail}/smimeInfo";

export const service = defineService(
  {
    ...google,
    // Scheduled sends and snoozes end with the account (src/forgetting.ts), its snoozed conversations
    // put back in the inbox first (src/before-removal.ts). With only Gmail off they
    // stay, and one that comes due meanwhile fails and is not tried again. A failed snooze is the
    // same either way.
    removal_costs: [
      {
        id: "mails",
        one: "This also cancels 1 planned mail.",
        several: "This also cancels {count} planned mails.",
        off: {
          one: "1 planned mail won't be sent if Gmail is off when it is due.",
          several:
            "{count} planned mails won't be sent if Gmail is off when they are due.",
        },
      },
      {
        id: "conversations",
        one: "1 snoozed conversation goes back to the inbox now.",
        several: "{count} snoozed conversations go back to the inbox now.",
        off: {
          one: "1 snoozed conversation stays archived if Gmail is off when it is due back.",
          several:
            "{count} snoozed conversations stay archived if Gmail is off when they are due back.",
        },
        undone: {
          one: "1 snoozed conversation stays archived in Gmail.",
          several: "{count} snoozed conversations stay archived in Gmail.",
        },
      },
      {
        id: "not_put_back",
        one: "iii tries again to put 1 snoozed conversation back in the inbox.",
        several:
          "iii tries again to put {count} snoozed conversations back in the inbox.",
        undone: {
          one: "1 snoozed conversation may still be archived in Gmail.",
          several:
            "{count} snoozed conversations may still be archived in Gmail.",
        },
      },
      {
        id: "untold",
        one: "1 planned mail did not go out, or may not have, and you have not been told yet.",
        several:
          "{count} planned mails did not go out, or may not have, and you have not been told yet.",
      },
    ],
    api: {
      ...google.api,
      tools: googleTools({
        // https://developers.google.com/workspace/gmail/api/reference/quota, "Gmail MCP toolset quotas"
        counts: { search_threads: 10 },
        names: Object.keys(TOOL_MARKS),
        scopes: [
          "https://www.googleapis.com/auth/gmail.readonly",
          "https://www.googleapis.com/auth/gmail.compose",
          "https://www.googleapis.com/auth/gmail.modify",
          "https://www.googleapis.com/auth/gmail.settings.basic",
        ],
        url: "https://gmailmcp.googleapis.com/mcp/v1",
      }),
      // What only the person holds: given once on the Connections page, put in the request by
      // connect, gone after the upload that carried it. No caller, and no function input, sees it.
      inputs: [
        {
          kind: "file",
          label: "Your S/MIME certificate (.p12 file)",
          name: "smime-pkcs12",
          needed: "on_demand",
          once: true,
          purpose:
            "Only for signing and decrypting mail with a certificate, as some companies require.",
          fills: [
            {
              doing: "add an S/MIME certificate to Gmail",
              path: SMIME_PATH,
              pointers: ["/pkcs12"],
            },
          ],
        },
        {
          kind: "text",
          label: "The password of your S/MIME certificate file",
          name: "smime-key-password",
          needed: "on_demand",
          once: true,
          purpose:
            "Only if you add a certificate and its file is locked with a password.",
          fills: [
            {
              doing: "add a password-protected S/MIME certificate to Gmail",
              path: SMIME_PATH,
              pointers: ["/encryptedKeyPassword"],
            },
          ],
        },
      ],
    },
  },
  { withoutTool: WITHOUT_TOOL }
);
