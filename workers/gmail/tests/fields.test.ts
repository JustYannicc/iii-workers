// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, those inside its lists and objects too, so a new field fails here
// until the line says it.
import assert from "node:assert/strict";

import { Predicate, Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { linesOf } from "./approvals.ts";

interface Case {
  readonly id: string;
  /** Names of the input's fields that no sample gives. */
  readonly missing: () => readonly string[];
  /** The line of the call as it is, and of each sample, by what the sample gives. */
  readonly lines: (crowded: boolean) => Promise<{
    readonly plain: string;
    readonly samples: readonly (readonly [string, string])[];
  }>;
}

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const jsonOf = Schema.decodeUnknownSync(Schema.Json);

/** Every property a JSON schema names, at any depth. */
const propertiesOf = (schema: Json): readonly string[] => {
  if (isList(schema)) {
    return schema.flatMap(propertiesOf);
  }
  if (!isObject(schema)) {
    return [];
  }
  return Object.entries(schema).flatMap(([key, value]) => [
    ...(key === "properties" && isObject(value) ? Object.keys(value) : []),
    ...propertiesOf(value),
  ]);
};

const keysOf = (value: Json): readonly string[] => {
  if (isList(value)) {
    return value.flatMap(keysOf);
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([key, each]) => [key, ...keysOf(each)])
    : [];
};

/**
 * Samples for every field of a contract: each a change of `plain` whose line has to differ from
 * `plain`'s and from every other sample's. `crowd` makes the line a long one.
 */
const fields = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  plain: I,
  crowd: Partial<I>,
  samples: { readonly [K in keyof I]-?: readonly Partial<I>[] }
): Case => {
  const all = Object.values<readonly Partial<I>[]>(samples).flat();
  return {
    id: contract.id,
    lines: async (crowded) => {
      const start = crowded ? { ...plain, ...crowd } : plain;
      const [first = "", ...rest] = await linesOf(describe, [
        start,
        ...all.map((sample) => ({ ...start, ...sample })),
      ]);
      return {
        plain: first,
        samples: all.map(
          (sample, at) => [JSON.stringify(sample), rest[at] ?? ""] as const
        ),
      };
    },
    missing: () => {
      const given = new Set([...Object.keys(samples), ...keysOf(jsonOf(all))]);
      const { definitions, schema } = Schema.toJsonSchemaDocument(
        contract.input
      );
      return propertiesOf(jsonOf([schema, definitions])).filter(
        (name) => !given.has(name)
      );
    },
  };
};

const LONG = "newsletter-".repeat(9);
const TEXT = "Plants for the winter. ".repeat(12);
const account = [{ account: "work" }];
// A draft's or a filter's id says nothing to a person: they know it by all that is in it, which is
// in the line, and the worker holds the call to it.
const KNOWN_BY_WHAT_IS_IN_IT: readonly never[] = [];

const mail = {
  bcc: [],
  cc: [],
  files: [],
  from: "bo@example.com",
  formatted: false,
  id: "r1",
  is_answer: false,
  links_shown_as: [],
  links_to: [],
  message_id: "m9",
  more_characters: 0,
  other_headers: [],
  other_plain_text: false,
  pictures: 0,
  reply_to: [],
  starts_with: "Hello",
  subject: "Hi",
  to: ["ada@example.com"],
};
const mailFields = {
  account,
  bcc: [{ bcc: ["cy@example.com"] }],
  cc: [{ cc: ["cy@example.com"] }],
  files: [{ files: ["plan.pdf"] }, { files: ["plan.pdf", "text/calendar"] }],
  from: [{ from: "team@example.com" }, { from: null }],
  formatted: [{ formatted: true }],
  id: KNOWN_BY_WHAT_IS_IN_IT,
  is_answer: [{ is_answer: true }],
  links_shown_as: [
    {
      links_shown_as: [
        { place: "pay.example.com", shown_as: "bank.example.com" },
      ],
    },
  ],
  links_to: [
    { links_to: ["pay.example.com"] },
    { links_to: ["pay.example.com", "example.com"] },
  ],
  message_id: KNOWN_BY_WHAT_IS_IN_IT,
  more_characters: [{ more_characters: 40 }],
  other_headers: [
    { other_headers: ["Disposition-Notification-To: bo@example.com"] },
  ],
  other_plain_text: [{ other_plain_text: true }],
  pictures: [{ pictures: 1 }, { pictures: 2 }],
  reply_to: [{ reply_to: ["cy@example.com"] }],
  starts_with: [{ starts_with: "Goodbye" }],
  subject: [{ subject: "Bye" }, { subject: null }],
  to: [{ to: ["cy@example.com"] }],
};
const crowdedMail = {
  more_characters: 900,
  starts_with: TEXT.slice(0, 200),
  subject: TEXT,
};
const PAIR = { encryptionKeyPairId: "k1", signingKeyPairId: "k2" };
const OTHER_PAIRS = [
  { signAndEncryptKeyPairs: { ...PAIR, encryptionKeyPairId: "k3" } },
  { signAndEncryptKeyPairs: { ...PAIR, signingKeyPairId: "k3" } },
];
const NOTHING_ELSE = {
  exclude_chats: null,
  has_attachment: null,
  negated_query: null,
  query: null,
  size: null,
  size_comparison: null,
  subject: null,
  to: null,
};
/** Settings as they are before the call. */
const LIMITED = {
  enableAutoReply: true,
  restrictToContacts: true,
  restrictToDomain: true,
};
const IMAP = {
  autoExpunge: true,
  enabled: true,
  expungeBehavior: "archive",
  maxFolderSize: 0,
} as const;
const POP = { accessWindow: "allMail", disposition: "archive" } as const;
const rawOf = (text: string) => Buffer.from(text).toString("base64");
const RAW =
  "From: ada@example.com\r\nTo: bo@example.com\r\nSubject: Hi\r\n\r\n";

const NEW_FILE = {
  data: "aGk=",
  filename: "b.txt",
  mime_type: "text/plain",
};

const cases: readonly Case[] = [
  fields(
    contracts.updateAnyDraft,
    contracts.describeUpdateAnyDraft,
    {
      files_gone: ["plan.pdf (8 bytes)"],
      id: "r1",
      message_id: "m9",
      pictures_gone: [],
      subject_now: "Plans",
    },
    { subject_now: TEXT },
    {
      account,
      // What is there afterwards is said by its kind: gmail::drafts::update changes it without asking.
      attachments: [
        { attachments: [NEW_FILE] },
        { attachments: [NEW_FILE, NEW_FILE] },
      ],
      bcc: [{ bcc: ["cy@example.com"] }],
      body: [{ body: "New" }],
      cc: [{ cc: ["cy@example.com"] }],
      // It goes with formatting_gone, which the line says, or the call is refused.
      drop_formatting: [],
      files_gone: [
        { files_gone: ["plan.pdf (9 bytes)"] },
        { files_gone: ["plan.pdf (8 bytes)", "text/calendar"] },
      ],
      formatting_gone: [["a signature"], ["a signature", "2 links"]].map(
        (formatting_gone) => ({
          body: "New",
          drop_formatting: true,
          formatting_gone,
        })
      ),
      forward_message_id: [{ forward_message_id: "m1" }],
      from: [{ from: "team@example.com" }],
      html: [{ html: "<p>New</p>" }],
      id: KNOWN_BY_WHAT_IS_IN_IT,
      message_id: KNOWN_BY_WHAT_IS_IN_IT,
      pictures_gone: [
        { pictures_gone: ["a.png (8 bytes)"] },
        { pictures_gone: ["a.png (8 bytes)", "b.png (8 bytes)"] },
      ],
      reply_all: [{ reply_all: true, reply_to_message_id: "m1" }],
      reply_to_message_id: [{ reply_to_message_id: "m1" }],
      subject: [{ subject: "New" }],
      subject_now: [{ subject_now: "Bills" }, { subject_now: null }],
      to: [{ to: ["cy@example.com"] }],
    }
  ),
  fields(
    contracts.reportSpam,
    contracts.describeReportSpam,
    { message_ids: ["m1"], senders: ["ada@example.com"] },
    { senders: [`${LONG}@example.com`] },
    {
      account,
      message_ids: [{ message_ids: ["m1", "m2"] }],
      senders: [
        { senders: ["bo@example.com"] },
        { senders: ["ada@example.com", "bo@example.com"] },
      ],
      thread_ids: [{ thread_ids: ["t1"] }, { thread_ids: ["t1", "t2"] }],
    }
  ),
  fields(
    contracts.sendDraft,
    contracts.describeSendDraft,
    mail,
    crowdedMail,
    mailFields
  ),
  fields(
    contracts.sendMessage,
    contracts.describeSendMessage,
    {
      body: "Happy holidays",
      from: "bo@example.com",
      subject: "Hi",
      to: ["ada@example.com"],
    },
    { body: TEXT.repeat(4), subject: TEXT },
    {
      account,
      bcc: [{ bcc: ["cy@example.com"] }],
      body: [{ body: "Goodbye" }],
      cc: [{ cc: ["cy@example.com"] }],
      from: [{ from: "team@example.com" }],
      reply_to_message_id: [{ reply_to_message_id: "m1" }],
      subject: [{ subject: "Bye" }],
      to: [
        { to: ["cy@example.com"] },
        { to: ["ada@example.com", "cy@example.com"] },
      ],
    }
  ),
  fields(
    contracts.createScheduled,
    contracts.describeCreateScheduled,
    { ...mail, account: "home", send_at: "2026-12-26T08:00:00+01:00" },
    crowdedMail,
    { ...mailFields, send_at: [{ send_at: "2026-12-27T08:00:00+01:00" }] }
  ),
  fields(
    contracts.unsubscribe,
    contracts.describeUnsubscribe,
    {
      body: "unsubscribe",
      from: "news@example.com",
      message_id: "m1",
      subject: "leave",
      to: ["leave@example.com"],
    },
    { body: TEXT, subject: TEXT },
    {
      account,
      body: [{ body: "stop" }],
      from: [{ from: "shop@example.com" }, { from: null }],
      message_id: KNOWN_BY_WHAT_IS_IN_IT,
      subject: [{ subject: "stop" }],
      to: [
        { to: ["out@example.com"] },
        { to: ["leave@example.com", "out@example.com"] },
      ],
    }
  ),
  fields(
    contracts.createAnyFilter,
    contracts.describeCreateAnyFilter,
    { forward: "cy@example.com", from: "ada" },
    { query: TEXT },
    {
      account,
      add_labels: [{ add_labels: ["TRASH"] }, { add_labels: ["SPAM"] }],
      archive: [{ archive: true }, { archive: false }],
      exclude_chats: [{ exclude_chats: true }, { exclude_chats: false }],
      forward: [{ forward: "di@example.com" }],
      from: [{ from: "bo" }],
      has_attachment: [{ has_attachment: true }, { has_attachment: false }],
      mark_read: [{ mark_read: true }, { mark_read: false }],
      negated_query: [{ negated_query: "is:chat" }],
      query: [{ query: "is:important" }],
      remove_labels: [{ remove_labels: ["Receipts"] }],
      size: [{ size: 100 }],
      size_comparison: [
        { size: 100, size_comparison: "larger" },
        { size: 100, size_comparison: "smaller" },
      ],
      star: [{ star: true }, { star: false }],
      subject: [{ subject: "Invoice" }],
      to: [{ to: "bo" }],
    }
  ),
  fields(
    contracts.deleteForwardingFilter,
    contracts.describeDeleteForwardingFilter,
    {
      add_labels: [],
      criteria: { ...NOTHING_ELSE, from: "ada" },
      forward: "cy@example.com",
      id: "f1",
      remove_labels: [],
    },
    { criteria: { ...NOTHING_ELSE, from: null, query: TEXT } },
    {
      account,
      add_labels: [{ add_labels: ["Receipts"] }],
      criteria: [
        { criteria: { ...NOTHING_ELSE, from: "bo" } },
        { criteria: { ...NOTHING_ELSE, from: null } },
        { criteria: { ...NOTHING_ELSE, from: null, query: "is:important" } },
        { criteria: { ...NOTHING_ELSE, from: null, negated_query: "is:x" } },
        { criteria: { ...NOTHING_ELSE, from: null, subject: "Invoice" } },
        { criteria: { ...NOTHING_ELSE, from: null, to: "bo" } },
        { criteria: { ...NOTHING_ELSE, from: null, has_attachment: true } },
        { criteria: { ...NOTHING_ELSE, exclude_chats: true, from: null } },
        {
          criteria: {
            ...NOTHING_ELSE,
            from: null,
            size: 9,
            size_comparison: "larger",
          },
        },
      ],
      forward: [{ forward: "di@example.com" }],
      id: KNOWN_BY_WHAT_IS_IN_IT,
      remove_labels: [{ remove_labels: ["INBOX"] }],
    }
  ),
  fields(
    contracts.updateVacation,
    contracts.describeUpdateVacation,
    {
      enableAutoReply: true,
      now: LIMITED,
      responseBodyPlainText: "Back soon",
    },
    { responseBodyPlainText: TEXT },
    {
      account,
      enableAutoReply: [{ enableAutoReply: false }],
      endTime: [{ endTime: "1798700000000" }],
      now: [
        { now: { ...LIMITED, enableAutoReply: false } },
        { now: { ...LIMITED, restrictToDomain: false } },
        { now: { ...LIMITED, endTime: "1798900000000" } },
        { now: { ...LIMITED, responseSubject: "Gone" } },
      ],
      responseBodyHtml: [
        { responseBodyHtml: "<b>Away</b>" },
        { responseBodyHtml: "" },
      ],
      responseBodyPlainText: [{ responseBodyPlainText: "At sea" }],
      responseSubject: [{ responseSubject: "Away" }],
      // Both are on now, so that alone changes nothing.
      restrictToContacts: [{ restrictToContacts: false }],
      restrictToDomain: [{ restrictToDomain: false }],
      startTime: [{ startTime: "1798600000000" }],
    }
  ),
  fields(
    contracts.updateAnyImap,
    contracts.describeUpdateAnyImap,
    { expungeBehavior: "deleteForever", now: IMAP },
    {},
    {
      account,
      autoExpunge: [{ autoExpunge: false }],
      enabled: [{ enabled: false }],
      // Only one value is taken, and the line is about it.
      expungeBehavior: KNOWN_BY_WHAT_IS_IN_IT,
      maxFolderSize: [{ maxFolderSize: 1000 }],
      now: [
        { now: { ...IMAP, enabled: false } },
        { now: { ...IMAP, maxFolderSize: 2000 } },
      ],
    }
  ),
  fields(
    contracts.updateAnyPop,
    contracts.describeUpdateAnyPop,
    { disposition: "trash", now: POP },
    {},
    {
      accessWindow: [
        { accessWindow: "disabled" },
        { accessWindow: "fromNowOn" },
      ],
      account,
      // Only one value is taken, and the line is about it.
      disposition: KNOWN_BY_WHAT_IS_IN_IT,
      now: [{ now: { accessWindow: "disabled", disposition: "archive" } }],
    }
  ),
  fields(
    contracts.updateSendAs,
    contracts.describeUpdateSendAs,
    { displayName: "Bo", sendAsEmail: "bo@example.com" },
    { signature: TEXT },
    {
      account,
      displayName: [{ displayName: "Bob" }],
      isDefault: [{ isDefault: true }],
      replyToAddress: [
        { replyToAddress: "cy@example.com" },
        { replyToAddress: "" },
      ],
      sendAsEmail: [{ sendAsEmail: "team@example.com" }],
      signature: [{ signature: "<b>Bo</b>" }, { signature: "" }],
      treatAsAlias: [{ treatAsAlias: true }, { treatAsAlias: false }],
    }
  ),
  fields(
    contracts.importMessage,
    contracts.describeImportMessage,
    { internal_date_source: "receivedTime", raw: rawOf(`${RAW}Hello`) },
    { raw: rawOf(`${RAW}${TEXT}`) },
    {
      account,
      // Without one it is dated as with this: tests/google-says.test.ts.
      internal_date_source: [{ internal_date_source: "dateHeader" }],
      labels: [{ labels: ["INBOX", "Receipts"] }],
      never_mark_spam: [{ never_mark_spam: true }, { never_mark_spam: false }],
      process_for_calendar: [
        { process_for_calendar: true },
        { process_for_calendar: false },
      ],
      raw: [
        { raw: rawOf(`${RAW}Howdy`) },
        { raw: rawOf(`${RAW.replace("ada@", "cy@")}Hello`) },
        { raw: rawOf(`${RAW.replace("bo@", "cy@")}Hello`) },
        { raw: rawOf(`${RAW.replace("Hi", "Yo")}Hello`) },
      ],
    }
  ),
  fields(
    contracts.startWatch,
    contracts.describeStartWatch,
    { topicName: "projects/demo/topics/mail" },
    {},
    {
      account,
      labelFilterBehavior: [
        { labelFilterBehavior: "include", labels: ["INBOX"] },
        { labelFilterBehavior: "exclude", labels: ["INBOX"] },
      ],
      labels: [{ labels: ["INBOX"] }, { labels: ["INBOX", "Receipts"] }],
      topicName: [{ topicName: "projects/demo/topics/other" }],
    }
  ),
  fields(
    contracts.createCseIdentity,
    contracts.describeCreateCseIdentity,
    {
      emailAddress: "bo@example.com",
      kept_at: ["https://keys.example.com"],
      signAndEncryptKeyPairs: PAIR,
    },
    {},
    {
      account,
      emailAddress: [{ emailAddress: "team@example.com" }],
      kept_at: [{ kept_at: ["https://other.example.com"] }],
      // One key pair or two, never both: marks.test.ts reads the line with one.
      primaryKeyPairId: [],
      signAndEncryptKeyPairs: OTHER_PAIRS,
    }
  ),
  fields(
    contracts.updateCseIdentity,
    contracts.describeUpdateCseIdentity,
    {
      emailAddress: "bo@example.com",
      kept_at: ["https://keys.example.com"],
      key_pairs_now: ["k0"],
      signAndEncryptKeyPairs: PAIR,
    },
    {},
    {
      account,
      emailAddress: [{ emailAddress: "team@example.com" }],
      kept_at: [{ kept_at: ["https://other.example.com"] }],
      key_pairs_now: [{ key_pairs_now: ["k9"] }],
      primaryKeyPairId: [],
      signAndEncryptKeyPairs: OTHER_PAIRS,
    }
  ),
  fields(
    contracts.reportPhishing,
    contracts.describeReportPhishing,
    { message_id: "m1" },
    {},
    { account, message_id: [{ message_id: "m2" }] }
  ),
  fields(
    contracts.sendConfidential,
    contracts.describeSendConfidential,
    { body: "Hello", expires_in_days: 7, to: ["ada@example.com"] },
    { body: TEXT },
    {
      account,
      attachments: [
        {
          attachments: [
            { data: "aGk=", filename: "a.pdf", mime_type: "application/pdf" },
          ],
        },
        {
          attachments: [
            { data: "aGk=", filename: "b.pdf", mime_type: "application/pdf" },
          ],
        },
        {
          attachments: [
            { data: "aGkgYm8=", filename: "a.pdf", mime_type: "image/png" },
          ],
        },
      ],
      bcc: [{ bcc: ["cy@example.com"] }],
      body: [{ body: "Bye" }],
      cc: [{ cc: ["cy@example.com"] }],
      expires_in_days: [
        { expires_in_days: 1 },
        { expires_in_days: 30 },
        { expires_in_days: 90 },
        { expires_in_days: 1825 },
      ],
      forward_message_id: [{ forward_message_id: "m1" }],
      from: [{ from: "team@example.com" }],
      html: [{ html: "<b>Hi</b>" }],
      passcode: [{ passcode: "sms" }, { passcode: "none" }],
      reply_all: [{ reply_all: true }, { reply_all: false }],
      reply_to_message_id: [{ reply_to_message_id: "m1" }],
      subject: [{ subject: "Hi" }],
      to: [{ to: ["cy@example.com"] }],
    }
  ),
  fields(
    contracts.checkMailFrom,
    contracts.describeCheckMailFrom,
    {
      address: "bo@example.org",
      password: "secret://OTHER_MAILBOX",
      port: 995,
      server: "pop.example.org",
      username: "bo",
    },
    {},
    {
      account,
      address: [{ address: "cy@example.org" }],
      label: [{ label: "Old" }],
      leave_copy: [{ leave_copy: true }, { leave_copy: false }],
      password: [{ password: "secret://THIRD_MAILBOX" }],
      port: [{ port: 110 }],
      server: [{ server: "mail.example.org" }],
      ssl: [{ ssl: true }, { ssl: false }],
      username: [{ username: "cy" }],
    }
  ),
  fields(
    contracts.updateAutoForwarding,
    contracts.describeUpdateAutoForwarding,
    {
      disposition: "leaveInInbox",
      emailAddress: "cy@example.com",
      enabled: true,
    },
    {},
    {
      account,
      disposition: [
        { disposition: "archive" },
        { disposition: "markRead" },
        { disposition: "trash" },
      ],
      emailAddress: [{ emailAddress: "di@example.com" }],
      enabled: [{ enabled: false }],
    }
  ),
  fields(
    contracts.createForwardingAddress,
    contracts.describeCreateForwardingAddress,
    { forwardingEmail: "cy@example.com" },
    {},
    { account, forwardingEmail: [{ forwardingEmail: "di@example.com" }] }
  ),
  fields(
    contracts.deleteForwardingAddress,
    contracts.describeDeleteForwardingAddress,
    { forwardingEmail: "cy@example.com" },
    {},
    { account, forwardingEmail: [{ forwardingEmail: "di@example.com" }] }
  ),
  fields(
    contracts.createDelegate,
    contracts.describeCreateDelegate,
    { delegateEmail: "cy@example.com" },
    {},
    { account, delegateEmail: [{ delegateEmail: "di@example.com" }] }
  ),
  fields(
    contracts.deleteDelegate,
    contracts.describeDeleteDelegate,
    { delegateEmail: "cy@example.com" },
    {},
    { account, delegateEmail: [{ delegateEmail: "di@example.com" }] }
  ),
  fields(
    contracts.verifySendAs,
    contracts.describeVerifySendAs,
    { sendAsEmail: "cy@example.com" },
    {},
    { account, sendAsEmail: [{ sendAsEmail: "di@example.com" }] }
  ),
  fields(
    contracts.createSendAs,
    contracts.describeCreateSendAs,
    { sendAsEmail: "cy@example.com" },
    { signature: TEXT },
    {
      account,
      displayName: [{ displayName: "Cy" }],
      replyToAddress: [{ replyToAddress: "di@example.com" }],
      sendAsEmail: [{ sendAsEmail: "di@example.com" }],
      signature: [{ signature: "Cy" }],
      treatAsAlias: [{ treatAsAlias: true }, { treatAsAlias: false }],
    }
  ),
  fields(
    contracts.deleteDraft,
    contracts.describeDeleteDraft,
    {
      bcc: [],
      cc: [],
      id: "r1",
      message_id: "m9",
      snippet: "Hello",
      subject: "Hi",
      to: ["ada@example.com"],
    },
    { snippet: TEXT, subject: TEXT },
    {
      account,
      bcc: [{ bcc: ["cy@example.com"] }],
      cc: [{ cc: ["cy@example.com"] }],
      id: KNOWN_BY_WHAT_IS_IN_IT,
      message_id: KNOWN_BY_WHAT_IS_IN_IT,
      snippet: [{ snippet: "Goodbye" }, { snippet: "" }],
      subject: [{ subject: "Bye" }, { subject: null }],
      to: [{ to: ["cy@example.com"] }, { to: [] }],
    }
  ),
  fields(
    contracts.deleteLabel,
    contracts.describeDeleteLabel,
    { id: "Label_7", name: "Receipts" },
    { name: TEXT.slice(0, 120) },
    { account, id: KNOWN_BY_WHAT_IS_IN_IT, name: [{ name: "Taxes" }] }
  ),
  fields(
    contracts.blockSender,
    contracts.describeBlockSender,
    { address: "ada@example.com" },
    { address: `${LONG}@example.com` },
    { account, address: [{ address: "cy@example.com" }] }
  ),
  fields(
    contracts.deleteSmime,
    contracts.describeDeleteSmime,
    {
      expiration: "1798700000000",
      id: "k1",
      isDefault: false,
      issuerCn: "Example CA",
      sendAsEmail: "bo@example.com",
    },
    { issuerCn: TEXT.slice(0, 60) },
    {
      account,
      expiration: [{ expiration: "1898700000000" }, { expiration: null }],
      id: [{ id: "k2" }],
      isDefault: [{ isDefault: true }],
      issuerCn: [{ issuerCn: "Another CA" }, { issuerCn: null }],
      sendAsEmail: [{ sendAsEmail: "team@example.com" }],
    }
  ),
  fields(
    contracts.obliterateCseKeyPair,
    contracts.describeObliterateCseKeyPair,
    { keyPairId: "k1", subjectEmailAddresses: ["bo@example.com"] },
    { subjectEmailAddresses: [`${LONG}@example.com`] },
    {
      account,
      keyPairId: [{ keyPairId: "k2" }],
      subjectEmailAddresses: [
        { subjectEmailAddresses: ["cy@example.com"] },
        { subjectEmailAddresses: ["bo@example.com", "cy@example.com"] },
        { subjectEmailAddresses: [] },
      ],
    }
  ),
  fields(
    contracts.saveTemplate,
    contracts.describeSaveTemplate,
    { draft_id: "r1" },
    {},
    {
      account,
      draft_id: [{ draft_id: "r2" }],
      replace_id: [{ replace_id: "t1" }, { replace_id: "t2" }],
    }
  ),
  fields(
    contracts.deleteSendAs,
    contracts.describeDeleteSendAs,
    { sendAsEmail: "cy@example.com" },
    {},
    { account, sendAsEmail: [{ sendAsEmail: "di@example.com" }] }
  ),
  fields(
    contracts.deleteForever,
    contracts.describeDeleteForever,
    { ids: ["m1"] },
    {},
    { account, ids: [{ ids: ["m2"] }, { ids: ["m1", "m2"] }] }
  ),
  fields(
    contracts.emptyTrash,
    contracts.describeEmptyTrash,
    {},
    {},
    { account }
  ),
  fields(contracts.emptySpam, contracts.describeEmptySpam, {}, {}, { account }),
];

test("every function that asks the person is gone through here", () => {
  const asking = Object.values(contracts).flatMap((each) =>
    Predicate.hasProperty(each, "approvalDescribe") &&
    each.approvalDescribe !== undefined &&
    Predicate.hasProperty(each, "id")
      ? [each.id]
      : []
  );
  assert.deepEqual(cases.map(({ id }) => id).toSorted(), asking.toSorted());
});

for (const { id, lines, missing } of cases) {
  test(`${id}: every field it takes changes the line`, async () => {
    assert.deepEqual(missing(), []);
    const { plain, samples } = await lines(false);
    const seen = new Map([[plain, "the plain call"]]);
    for (const [sample, line] of samples) {
      assert.doesNotMatch(line, /refused/iu, sample);
      assert.equal(seen.get(line), undefined, `${sample} is not in: ${line}`);
      seen.set(line, sample);
    }
  });

  test(`${id}: beside a long text every field is still there, or the call is refused`, async () => {
    const { plain, samples } = await lines(true);
    for (const [sample, line] of samples) {
      assert.ok(line.length <= 256, line);
      assert.notEqual(line, plain, sample);
    }
  });
}
