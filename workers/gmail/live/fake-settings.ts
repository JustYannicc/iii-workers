// The settings part of the Gmail fake (live/fake.ts): IMAP, POP, language, vacation,
// auto-forwarding, forwarding addresses, send-as with S/MIME, and client-side encryption, kept
// per account in one map, in the shapes Google documents. Filters stay in fake.ts.
import type { Fake } from "../../../packages/google-suite/live/fake.ts";

type Request = Parameters<Fake["answer"]>[0];
type Answer = NonNullable<ReturnType<Fake["answer"]>>;

const ok = (body: unknown): Answer => ({ body, status: 200 });
const NO_CONTENT: Answer = { body: null, status: 204 };
const notFound = (): Answer => ({
  body: { error: { code: 404, message: "Requested entity was not found." } },
  status: 404,
});

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};

const SIMPLE: Readonly<Record<string, Record<string, unknown>>> = {
  autoForwarding: { enabled: false },
  imap: { autoExpunge: true, enabled: true, expungeBehavior: "archive" },
  language: { displayLanguage: "en" },
  pop: { accessWindow: "disabled", disposition: "leaveInInbox" },
  vacation: { enableAutoReply: false },
};

/** Per account: each setting, the send-as aliases, certificates, identities and key pairs. */
export interface Settings {
  readonly simple: Map<string, Record<string, unknown>>;
  readonly sendAs: Map<string, Record<string, unknown>>;
  readonly smime: Map<string, Record<string, unknown>>;
  readonly identities: Map<string, Record<string, unknown>>;
  readonly keyPairs: Map<string, Record<string, unknown>>;
  next: number;
}

export const seedSettings = (account: string): Settings => ({
  identities: new Map(),
  keyPairs: new Map(),
  next: 1,
  sendAs: new Map([
    [
      `${account}@example.com`,
      {
        displayName: account,
        isDefault: true,
        isPrimary: true,
        sendAsEmail: `${account}@example.com`,
      },
    ],
    [
      `team-${account}@example.com`,
      {
        displayName: `${account} team`,
        sendAsEmail: `team-${account}@example.com`,
        verificationStatus: "accepted",
      },
    ],
  ]),
  simple: new Map(Object.entries(SIMPLE)),
  smime: new Map(),
});

const sendAs = (
  store: Settings,
  [address, sub, id, verb]: (string | undefined)[],
  { body, method }: Request
): Answer | undefined => {
  if (address === undefined) {
    return ok({ sendAs: [...store.sendAs.values()] });
  }
  const alias = store.sendAs.get(decodeURIComponent(address));
  if (alias === undefined) {
    return notFound();
  }
  if (sub !== "smimeInfo") {
    if (method === "PATCH") {
      Object.assign(alias, record(body));
    }
    return ok(alias);
  }
  if (id === undefined && method === "POST") {
    const made = {
      id: `c${(store.next += 1)}`,
      isDefault: false,
      issuerCn: "Example CA",
    };
    store.smime.set(made.id, made);
    return ok(made);
  }
  if (id === undefined) {
    return ok({ smimeInfo: [...store.smime.values()] });
  }
  const certificate = store.smime.get(decodeURIComponent(id));
  if (certificate === undefined) {
    return notFound();
  }
  if (method === "DELETE") {
    store.smime.delete(decodeURIComponent(id));
    return NO_CONTENT;
  }
  if (verb === "setDefault") {
    certificate.isDefault = true;
    return NO_CONTENT;
  }
  return ok(certificate);
};

const cse = (
  store: Settings,
  [kind, key]: (string | undefined)[],
  { body, method }: Request
): Answer | undefined => {
  const [id, action] = decodeURIComponent(key ?? "").split(":");
  const table = kind === "identities" ? store.identities : store.keyPairs;
  if (key === undefined && method === "POST") {
    const made =
      kind === "identities"
        ? record(body)
        : {
            ...record(body),
            enablementState: "enabled",
            keyPairId: `k${(store.next += 1)}`,
          };
    table.set(String(made.emailAddress ?? made.keyPairId), made);
    return ok(made);
  }
  if (key === undefined) {
    return ok(
      kind === "identities"
        ? { cseIdentities: [...table.values()] }
        : { cseKeyPairs: [...table.values()] }
    );
  }
  const found = table.get(id ?? "");
  if (found === undefined) {
    return notFound();
  }
  if (method === "DELETE" || action === "obliterate") {
    table.delete(id ?? "");
    return NO_CONTENT;
  }
  if (action === "enable" || action === "disable") {
    found.enablementState = `${action}d`;
  } else if (method === "PATCH") {
    Object.assign(found, record(body));
  }
  return ok(found);
};

/** The answer of a settings route this file keeps, or undefined for filters and unknown ones. */
export const answerSettings = (
  store: Settings,
  [what, ...rest]: (string | undefined)[],
  request: Request
): Answer | undefined => {
  if (what === "sendAs") {
    return sendAs(store, rest, request);
  }
  if (what === "cse") {
    return cse(store, rest, request);
  }
  if (what === "forwardingAddresses") {
    const addresses = [
      {
        forwardingEmail: "archive@example.com",
        verificationStatus: "accepted",
      },
    ];
    const [address] = rest;
    if (address === undefined) {
      return ok({ forwardingAddresses: addresses });
    }
    const found = addresses.find(
      (each) => each.forwardingEmail === decodeURIComponent(address)
    );
    return found === undefined ? notFound() : ok(found);
  }
  const setting = store.simple.get(what ?? "");
  if (setting === undefined) {
    return undefined;
  }
  if (request.method === "PUT") {
    store.simple.set(what ?? "", record(request.body));
  }
  return ok(store.simple.get(what ?? ""));
};
