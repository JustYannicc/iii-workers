// What the page says when something it asked of connect did not go through: only sentences written
// here or in iii-effect-ui, never a string that travelled with the failure. A failure connect
// built carries a phrase id (`said.id`). The page looks it up in the table below and says
// its own sentence for it, filling in only what the page itself holds (the name on the suite's
// row) and, where a sentence has one, an HTTP status or account count that decodes as a whole number. Nothing else
// of the failure is read: not its `reason`, not its other fields, not the text arguments of its
// phrase. An id not in the table, a failure without a phrase, a call that failed in the console's
// client, an engine's refusal or a defect is said in one generic sentence.
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { PageInputError } from "iii-effect-ui";
import { ranUnwritten } from "iii-effect/client";
import { CallFailed } from "iii-effect/contract";

import { blockedSiteWords } from "../../src/connection-status.ts";
import type {
  NotHere,
  WebNotReady,
  WebRouteState,
} from "../../src/contracts.ts";
import { isOwnLabel } from "../../src/own-label.ts";
import { amazonSignInPhrases } from "../../src/phrases/amazon-sign-in.ts";
import { deviceSignInPhrases } from "../../src/phrases/device-sign-in.ts";
import { pinSignInPhrases } from "../../src/phrases/pin-sign-in.ts";
import { webAccountsPhrases } from "../../src/phrases/web-accounts.ts";
import { SaidSpec } from "../../src/said-spec.ts";
import type { Saying } from "../../src/said-spec.ts";
import { readAs } from "./both-ways.ts";
import type { BothWays } from "./both-ways.ts";

interface Said {
  message: string;
  /** The same on a console of one's own, where it names an account by its email. */
  open?: string;
  /** The service list supplies the explanation, even if the row changes tabs. */
  serviceNotReady?: true;
  /** The call it is about was refused: what was read before is no longer the person's to see. */
  refused?: true;
}

/** A sentence the page itself says, as a failure: shown as it is. */
export class SaidHere extends Data.TaggedError("SaidHere")<Readonly<Said>> {}

/** Such a failure for a sentence that names an account. */
export const saidBothWays = (text: BothWays): SaidHere =>
  new SaidHere({ message: readAs(text, true), open: readAs(text, false) });

/**
 * The codes of a call that iii itself refused. A failure this page can't read is none of them, as it
 * is elsewhere (iii-effect-ui's `noAnswer`): a worker newer than the page would close an open sign-in.
 */
const REFUSED: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "NAMESPACE_FORBIDDEN",
  "denied",
  "held",
]);

const wasRefused = (failure: Failure | Error): boolean =>
  failure instanceof SaidHere
    ? failure.refused === true
    : failure instanceof CallFailed && REFUSED.has(failure.code);

/**
 * Whether a read's failure leaves what it answered before standing. Only a refusal clears it: an
 * open sign-in, a dialog or a half-filled form never goes because one read failed.
 */
export const leavesLast = (failure: Error): boolean => !wasRefused(failure);

/** A sign-in that ended with nothing said against it: the person closed it, or said no to it. */
export const NOT_FINISHED = "The sign-in was not finished.";

/** What any failure the page has no sentence of its own for is said as. */
export const GENERIC =
  "It didn't go through, and the reason can't be shown here. Try again.";
/** The same where what was asked for ran and only its answer was lost: a second time may do it twice. */
export const RAN =
  "This may have gone through, but its answer couldn't be read. Look before you try again.";

const Status = Schema.Int;
const statusOf = (said: Saying | undefined): number | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(Status)(said?.args.status));
const isSaying = Schema.is(SaidSpec);
const argSaying = (said: Saying, name: string): Saying | undefined => {
  const arg = said.args[name];
  return isSaying(arg) ? arg : undefined;
};

/** What a key check's answer meant (keys.check-answered's `meant`), in the page's words. */
const checkMeant = (meant: Saying | undefined): string => {
  const status = statusOf(meant);
  switch (meant?.id ?? "") {
    case "keys.answered-200": {
      return "answered, but not with whose the key is";
    }
    case "keys.answered-402": {
      return "wants a payment for this key first (HTTP 402)";
    }
    case "keys.answered-403": {
      return "does not let this key ask whose it is (HTTP 403)";
    }
    case "keys.answered-404": {
      return "has nothing where it is asked whose the key is (HTTP 404)";
    }
    case "keys.answered-429": {
      return "is too busy to answer now (HTTP 429). Try again in a minute";
    }
    case "keys.answered-server": {
      return status === undefined
        ? "had trouble answering. Try again later"
        : `had trouble answering (HTTP ${status}). Try again later`;
    }
    case "keys.answered-other": {
      return status === undefined
        ? "did not answer as expected when asked whose the key is"
        : `answered HTTP ${status} when asked whose the key is`;
    }
    default: {
      return "did not answer as expected when asked whose the key is";
    }
  }
};

// The page's sentence for each phrase the functions it calls can fail with: keep-secret and
// clients::set, link-new-key and link, inputs set and remove, rename, label, remove, set-default,
// import and import-check, sign-in, and the MCP door's clients. Kept here, small, rather than
// connect's whole phrase table, which the page's bundle does not carry.

/** The page's sentence for each phrase that needs nothing of the failure. */
const PLAIN = new Map<string, string>([
  // The service's description changed between this page's read and the click.
  [
    "connecting.not-yet",
    "This sign-in can't start yet. Reload the page to see why.",
  ],
  // A key given on the page (link-new-key, link).
  [
    "keys.not-found",
    "This key isn't kept on this server any more. Paste the key again.",
  ],
  [
    "keys.unreadable",
    "This key couldn't be read just now. In a moment, paste the key again.",
  ],
  ["keys.user-colon", "A user cannot hold a colon."],
  ["keys.client-secret", "This is an OAuth app's client secret, not a key."],
  [
    "keys.linked-elsewhere",
    "This key is already linked to another account. Remove that account first to use the key here.",
  ],
  [
    "keys.is-sign-in",
    "That is a sign-in kept here, not a key. Paste the key itself.",
  ],
  [
    "keys.shared",
    "Other parts of this server can read this key too. Paste it here instead.",
  ],
  [
    "keys.wrong-person",
    "This account is another person's, not the one this key is for.",
  ],
  [
    "keys.meanwhile",
    "This account was connected or changed while the key was checked. Look at it, then paste the key again.",
  ],
  [
    "keys.not-kept",
    "The key could not be kept. In a moment, paste the key again.",
  ],
  // A declared service's copy (declared-copies.ts): never the name it is kept under.
  ["declared.kept-elsewhere", "A key for this is already kept on this server."],
  [
    "declared.kept-unreadable",
    "A key for this is already kept on this server, and this page can't replace it. Remove it on the server first, then connect it here.",
  ],
  ["declared.not-kept", "The key could not be kept. Try again in a moment."],
  [
    "keys.store-refused",
    "The key couldn't be kept on this server. In a moment, paste the key again.",
  ],
  [
    "key-bindings.nowhere",
    "There's no record that this key was given here for this site, so it isn't sent. Paste the key again.",
  ],
  [
    "services.bad-id",
    "The service id must start with a lowercase letter or digit and use up to 32 lowercase letters, digits or dashes.",
  ],
  // An OAuth app given on the page (keep-secret, clients::set).
  [
    "client-secrets.kept-for-else",
    "That secret was kept for something else. Give the client secret again.",
  ],
  ["client-secrets.is-key", "That secret is a key, not a client secret."],
  [
    "client-secrets.use-field",
    "Give the client secret in its field on this page.",
  ],
  [
    "services.client-secret-is-sign-in",
    "That secret is a sign-in, not a client secret.",
  ],
  [
    "services.not-kept",
    "The client secret could not be kept. Try again in a moment.",
  ],
  // A named OAuth client added, changed or removed (clients::add, clients::update, clients::remove).
  [
    "oauth-clients.id-bound-one",
    "An account signed in with this client, so its client ID can't change. Add a new client with the new ID instead.",
  ],
  [
    "oauth-clients.id-bound",
    "Accounts signed in with this client, so its client ID can't change. Add a new client with the new ID instead.",
  ],
  [
    "oauth-clients.remove-bound-one",
    "An account signed in with this client, so it can't be removed. Sign that account in with another client, or remove it, first.",
  ],
  [
    "oauth-clients.remove-bound",
    "Accounts signed in with this client, so it can't be removed. Sign them in with another client, or remove them, first.",
  ],
  ["oauth-clients.nothing", "Nothing was changed: give something to change."],
  [
    "oauth-clients.agents-bound",
    "Agents use an account through this client, so its client ID can't change. First turn off {{suite}}'s tools for agents under What it may do, for every account that has them.",
  ],
  [
    "oauth-clients.agents-remove-bound",
    "Agents use an account through this client, so it can't be removed. First turn off {{suite}}'s tools for agents under What it may do, for every account that has them.",
  ],
  [
    "accounts.agents-changed",
    "That name now belongs to a different account. Nothing was changed. Check the account and try again.",
  ],
  [
    "accounts.no-agents-tools",
    "{{suite}} has no tools of its own for agents here, so nothing was changed.",
  ],
  [
    "accounts.agents-sign-in-first",
    "Agents have no working sign-in for this {{suite}} account yet. Turn on {{suite}}'s tools for agents under What it may do first.",
  ],
  [
    "oauth-clients.no-agents",
    "A client for agents can't be used here, so nothing was changed.",
  ],
  // A sign-in for agents, which belongs to an account.
  [
    "sign-in.agents-alone",
    "This goes with an account that is connected. Add that account first, then try again.",
  ],
  [
    "sign-in.agents-gone",
    "The account was removed or changed before this finished, so nothing was connected for agents.",
  ],
  [
    "sign-in.agents-nothing",
    "Nothing that is on for this account has tools for agents, so there is nothing to ask for.",
  ],
  [
    "sign-in.agents-off",
    "Signing accounts in for agents is switched off here.",
  ],
  // An account's inputs (inputs::set, inputs::remove).
  [
    "input-functions.store-silent",
    "Something on this server didn't answer just now. Try again in a moment.",
  ],
  ["input-functions.not-kept", "It could not be kept. Give it again."],
  ["input-functions.file-needed", "This input is a file: choose one."],
  ["input-functions.text-needed", "Type or paste it first."],
  [
    "input-functions.for-whom-changed",
    "iii doesn't need this any more, or needs it for somebody else now. Look at the account again.",
  ],
  [
    "functions.not-removed",
    "It could not be removed: its session could not be deleted. Remove it again.",
  ],
  [
    "functions.being-removed",
    "It is being removed already. Wait until that is done.",
  ],
  [
    "functions.nothing-on",
    "One thing it may do has to stay on. To stop them all, remove the account.",
  ],
  // An account brought in (import, import-check).
  [
    "importer.not-export",
    "This isn't an export: an export's name starts with IMPORT_. Give the name of a secret made for this import.",
  ],
  [
    "importer.shared",
    "Other parts of this server can read this export too. Keep it as a secret only Connections reads, then bring it in again.",
  ],
  [
    "importer.store-silent",
    "This server didn't answer when asked for the export. Try again in a moment.",
  ],
  [
    "importer.not-found",
    "There's no export of that name on this server. Check its name.",
  ],
  [
    "importer.renewed-not-kept",
    "The sign-in was renewed, but it couldn't be kept here. Sign in again.",
  ],
  [
    "importer.parked",
    "The renewed sign-in is kept beside the export, under its name with _RENEWED at the end. Bring it in under that name.",
  ],
  [
    "importer.other-site",
    "This account is connected to another address now. Give this one another name.",
  ],
  [
    "importer.wrong-person",
    "This account is another person's, not the one this sign-in is for.",
  ],
  [
    "importer.not-saved",
    "The sign-in could not be saved here; the export still holds it, so bring it in again.",
  ],
  // Rename to a name another account has or had, or a new account under one taken meanwhile.
  [
    "accounts.name-given",
    "That name is, or may have been, another account's. Pick another one.",
  ],
  [
    "credentials.store-silent",
    "Something on this server didn't answer just now. Try again in a moment.",
  ],
  // A file given for an account's input (inputs::set).
  ["inputs.not-base64", "That file didn't arrive whole. Choose it again."],
  [
    "inputs.too-large",
    "That file is too large for this input. Choose a smaller one.",
  ],
  // A sign-in started in iii's browser, or an account brought in.
  [
    "sign-in.busy",
    "Too many sign-ins were started and not finished. Wait a few minutes and try again.",
  ],
  [
    "sign-in.not-saved",
    "The sign-in worked but could not be saved here. Try again in a moment.",
  ],
  // Removing an account deletes the web sessions kept for it.
  [
    "web-session-custody.store-silent",
    "Something on this server didn't answer just now. Try again in a moment.",
  ],
  // The MCP door's clients.
  [
    "mcp-clients.store-refused",
    "The agent's key couldn't be kept on this server, so nothing was made. Try again.",
  ],
  // The sign-in of an MCP server added on the page.
  [
    "mcp-servers.declined",
    "The sign-in was declined. Use Sign in on the server's row to try again.",
  ],
  [
    "mcp-servers.unconfirmed",
    "Couldn't tell whether the sign-in worked. Look at the server's row in a moment.",
  ],
]);

/** What connect says of a sign-in by code in words the row does not use. */
const codeWords = {
  "amazon-sign-in.not-registered": (name: string) =>
    `Amazon did not finish the sign-in for ${name}. Start it again.`,
  "amazon-sign-in.not-saved": () =>
    "You signed in at Amazon, but this server couldn't save it. In your Amazon account, remove the device it added, then try again.",
  "pin-sign-in.no-client": (name: string) =>
    `The ${name} sign-in couldn't start on this server. Try again in a moment.`,
};

/** A sign-in by code that could not start because this server is offline (device-sign-in.ts). */
const codeOffline = (name: string) =>
  `This server couldn't reach the network, so the ${name} sign-in did not start. Try again once it is online.`;

/** The page's sentence for each phrase that names the suite, from the name on the page's own row. */
const NAMED = new Map<string, (name: string, said: Saying) => string>([
  // A sign-in by code started on the row (code-sign-in).
  ...Object.entries({
    ...amazonSignInPhrases,
    ...deviceSignInPhrases,
    ...pinSignInPhrases,
  }).map(
    ([id, text]) =>
      [
        id,
        (name: string) =>
          text
            .replaceAll("{{suite}}", () => name)
            .replaceAll("{{service}}", () => name),
      ] as const
  ),
  [
    "device-sign-in.request-refused",
    () =>
      "AWS refused to start the sign-in without saying why. Try again in a moment.",
  ],
  ...Object.entries(codeWords),
  ["check.offline", codeOffline],
  [
    "service-owners.kept",
    (name) => `${name} stays on the list: accounts still use it.`,
  ],
  ["credentials.site-not-sent-to", blockedSiteWords],
  // A declared one_time key sent without a key (declared-copies.ts).
  ["declared.paste-it", (name) => `Paste the key to give it to ${name}.`],
  [
    "declared.not-shaped",
    (name) => `That doesn't look like a key for ${name}.`,
  ],
  // Signing an account in again asked for a service it does not have on (sign-in.ts).
  [
    "sign-in.renew-widens",
    (name) =>
      `Signing in again renews only what this ${name} account has on. Turn other services on from its row instead.`,
  ],
  // A web account's sign-in and its Continue (web-sign-in, web-continue).
  [
    "web-sign-in.unknown-home",
    (name) => `Choose a website listed for ${name}.`,
  ],
  [
    "web-sign-in.name-account",
    (name) =>
      `${name} has an account here already. Say which account this sign-in is for.`,
  ],
  [
    "web-sign-in.choose-app",
    () => "Choose the app account for this website on the Connections page.",
  ],
  [
    "web-sign-in.no-app",
    (name) =>
      `Sign in to the app account for ${name} first, then choose it for this website.`,
  ],
  [
    "web-sign-in.wrong-app",
    () =>
      "This website account cannot be linked to that app account. Remove the website account first to start a new link.",
  ],
  [
    "web-sign-in.linked",
    () => "Remove the linked website account before removing this app account.",
  ],
  [
    "web-sign-in.no-tab",
    () => "The website did not open a sign-in for you to finish. Try again.",
  ],
  [
    "web-sign-in.not-web",
    (name) => `${name} is not signed in through a site's own pages.`,
  ],
  [
    "web-sign-in.no-keeper",
    (name) =>
      `${name}'s sign-in could not be started: signing in to websites is not running on this machine. Nothing for you to do; try again once it runs.`,
  ],
  [
    "web-sign-in.not-checked",
    (name) =>
      `${name}'s sign-in could not be checked: signing in to websites did not answer. Try again in a moment.`,
  ],
  [
    "web-sign-in.not-discarded",
    (name) =>
      `${name}'s sign-in could not be discarded: signing in to websites did not answer. Try again in a moment.`,
  ],
  [
    "web-sign-in.not-kept",
    (name) =>
      `${name} was not connected: the account could not be kept. Try again.`,
  ],
  [
    "web-sign-in.not-started",
    (name) =>
      `${name}'s sign-in could not be started: signing in to websites did not answer. Try again in a moment.`,
  ],
  [
    "web-sign-in.not-continued",
    (name) =>
      `${name}'s sign-in could not go on: signing in to websites did not answer. Try again in a moment.`,
  ],
  [
    "keys.unreachable",
    (name) =>
      // One way to try again, not two: the row adds nothing after a sentence that ends with it.
      `${name} couldn't be reached to check the key. In a moment, paste the key again.`,
  ],
  [
    "keys.withheld",
    (name) =>
      `${name} said who the key is for in a form this page can't keep. Paste the key again.`,
  ],
  [
    "keys.stored-owner-only",
    (name) =>
      `${name}'s key is used only by the part of this server it belongs to, so a key already kept here isn't connected from this page. Paste the key to connect it.`,
  ],
  [
    "keys.refused-401",
    (name) => `${name} refused the key (HTTP 401). Check it was copied whole.`,
  ],
  [
    "keys.refused-with-user",
    (name) =>
      `${name} refused the email address or the key (HTTP 401). Check both. If they are right, your company may not allow keys: ask its ${name} admin.`,
  ],
  [
    "keys.user-not-let-in",
    (name) =>
      `${name} doesn't let this key in (HTTP 403). Your company may not allow keys, or you may not use that site: ask its ${name} admin.`,
  ],
  [
    "keys.nothing-at-site",
    (name) =>
      `There is no ${name} at that address (HTTP 404). Check the address.`,
  ],
  // A key check of a service that signs in as a client: what it refused with is not repeated.
  [
    "credentials.client-refused",
    (name) =>
      `${name} refused the client ID or secret. Check both were copied whole.`,
  ],
  // A sign-in started in iii's browser, or an account brought in.
  [
    "sign-in.account-changed",
    (name) =>
      `${name}'s setup changed while you were signing in, so nothing was kept. Start the sign-in again.`,
  ],
  [
    "sign-in.renew-no-store",
    () =>
      "This account no longer has a supported marketplace. Remove it, then connect it again.",
  ],
  [
    "sign-in.finishing",
    (name) =>
      `Another sign-in of this ${name} account is still finishing. Try again in a moment.`,
  ],
  [
    "sign-in.unavailable",
    (name) =>
      `The ${name} sign-in is no longer available here. Start again from the Connections page.`,
  ],
  [
    "sign-in.refused-at-start",
    (name) =>
      `${name} answered, but refused to start the sign-in. Trying again right away won't change that.`,
  ],
  [
    "sign-in.not-reached",
    (name) =>
      `${name} could not be reached to start the sign-in. Try again in a moment.`,
  ],
  [
    "sign-in.client-not-set",
    (name) =>
      `That client isn't set up for ${name} here any more. Pick another client and sign in again.`,
  ],
  [
    "sign-in.bound-client-gone",
    (name) =>
      `The client this ${name} account signed in with isn't set up here any more. Pick a client and sign it in again.`,
  ],
  [
    "oauth-clients.unknown",
    (name) => `That client isn't one of ${name}'s any more. Reload the page.`,
  ],
  [
    "oauth-clients.name-taken",
    (name) => `${name} already has a client with that name. Give it another.`,
  ],
  [
    "oauth-clients.id-taken",
    (name) =>
      `${name} already has a client with that client ID. Change that one instead.`,
  ],
  [
    "oauth-clients.secret-required",
    (name) => `${name} requires a client secret. Enter it with the client ID.`,
  ],
  [
    "oauth-clients.secret-shared",
    (name) =>
      `That secret is another of ${name}'s clients'. Give this client its own.`,
  ],
  [
    "oauth-clients.raced",
    (name) =>
      `${name}'s clients changed while this was saved, so nothing was changed. Try again.`,
  ],
  [
    "oauth-clients.not-changed",
    (name) =>
      `${name}'s clients couldn't be changed just now, so nothing was. Try again in a moment.`,
  ],
  [
    "sign-in.not-set-up",
    (name) =>
      `Nobody can sign in to ${name} here yet: its app has to be set up once. Set it up from its row; reload the page if it isn't there.`,
  ],
  [
    "sign-in.renewal-lost-kept",
    (name) =>
      `${name}'s setup changed while this account was being signed in again, so it wasn't saved. Sign in again from its row.`,
  ],
  // The service said in the body that the key is refused (api.token_refused): no status said.
  [
    "keys.refused",
    (name) => `${name} refused the key. Check it was copied whole.`,
  ],
  // Replace key with a key the service names another account for.
  [
    "keys.other-account",
    (name) =>
      `${name} says this key is for another account than the one it would replace. Remove this account first, then paste the key again.`,
  ],
  // Replace key on a declared row whose copy's name holds nothing to replace (replace-consent).
  [
    "declared.no-copy",
    (name) =>
      `There's no ${name} key here to replace. Reload the page to see what its row offers.`,
  ],
  [
    "keys.check-answered",
    (name, said) =>
      `${name} ${checkMeant(argSaying(said, "meant"))}. This is the check, not necessarily your key.`,
  ],
  [
    "keys.takes-client",
    (name) => `${name} takes an OAuth app's client, not a key alone.`,
  ],
  [
    "keys.takes-user",
    (name) => `${name} takes the key with a user, such as the account's email.`,
  ],
  ["keys.no-such-field", (name) => `${name} asks for no field of that name.`],
  [
    "keys.field-empty",
    (name) => `Give every field ${name} asks for beside the key; one is empty.`,
  ],
  [
    "keys.already-linked",
    (name) => `This key is already linked as another account of ${name}.`,
  ],
  [
    "keys.signs-in",
    (name) => `${name} is connected by signing in, not with a key.`,
  ],
  ["sites.say-which", (name) => `Say which ${name} site to connect.`],
  [
    "sites.not-a-site",
    (name) =>
      `That isn't an address of ${name}. Open ${name} and take it from the address bar.`,
  ],
  [
    "sites.kept-elsewhere",
    (name) =>
      `This account is connected to another ${name} site. An account at another site needs a name of its own, or use Add account.`,
  ],
  [
    "services.apps-one-site",
    (name) =>
      `${name}'s apps belong to one site: give the site this app was made at.`,
  ],
  ["services.takes-key", (name) => `${name} takes a key; it has no OAuth app.`],
  ["services.no-services", (name) => `${name} has no services.`],
  [
    "input-functions.not-declared",
    (name) => `${name} asks for no input of that name.`,
  ],
  [
    "importer.no-longer-accepted",
    (name) =>
      `${name} no longer accepts that sign-in; it has to be signed in again.`,
  ],
  [
    "importer.unreachable",
    (name) =>
      `${name} could not be reached to check the sign-in. Try again in a moment.`,
  ],
  [
    "importer.no-new-token",
    (name) =>
      `${name} renewed the sign-in but gave nothing to renew it with next time, so it can't be kept. Sign in again.`,
  ],
  [
    "importer.id-token",
    (name) =>
      `An import cannot confirm which ${name} account is yours. Sign in directly through Connections.`,
  ],
  [
    "importer.takes-key",
    (name) => `${name} is connected with a key, not a sign-in.`,
  ],
  [
    "importer.set-app",
    (name) => `Give ${name} the OAuth app this sign-in was issued to first.`,
  ],
  [
    "importer.nothing-granted",
    (name) =>
      `That sign-in was not granted what any ${name} service here needs.`,
  ],
  ["importer.no-identity", (name) => `${name} would not say who signed in.`],
  [
    "importer.already-connected",
    (name) =>
      `Whoever this sign-in is for is already connected as another account of ${name}.`,
  ],
]);

/**
 * Why a web account's sign-in cannot start now, by connect's code for it
 * (connect::accounts::web-can-sign-in's `why`): the page says its own sentence, never the
 * `reason` that came with the answer.
 */
const NOT_READY = new Map<typeof WebNotReady.Type, string>([
  [
    "browser_unavailable",
    "iii's browser is not answering, so the sign-in page cannot open. Nothing for you to do; this comes back once the browser runs.",
  ],
  [
    "no_keeper",
    "Signing in to websites is not running on this machine. Nothing for you to do; this comes back once it runs.",
  ],
  [
    "not_answered",
    "Signing in to websites did not answer just now. Try again in a moment.",
  ],
  ["other", "This sign-in cannot start right now. Try again in a moment."],
  [
    "route_unavailable",
    "This site goes out through an exit node, and the server's connection to it isn't up. The Tailscale setup steps say what's missing.",
  ],
  [
    "unknown_site",
    "Signing in to this site isn't set up on this server yet. It's set up on the server itself, not here.",
  ],
]);

/** The exit node a site goes out through, as the person named its route: "your home exit node". */
const exitNode = (route: string | undefined) =>
  route === undefined ? "your exit node" : `your ${route} exit node`;

/**
 * Why the route a site goes out through is not up, by connect's code for it, naming the site and
 * the exit node. The exit node is the subject only when it is the one that is offline: otherwise
 * what is not up is the server's connection to it, which is all the code can vouch for.
 */
const ROUTE_NOT_UP: Record<
  typeof WebRouteState.Type,
  (name: string, node: string) => string
> = {
  browser_takes_no_proxy: (name, node) =>
    `iii's browser here can't go out through ${node}, so ${name} can't sign in from here yet. Nothing for you to do.`,
  down: (name, node) =>
    `${name} goes out through ${node}, and the server's connection to it isn't up. The Tailscale setup steps say what's missing.`,
  elsewhere: (name) =>
    `${name} is set to sign in from another device, which iii can't do yet. Change where it signs in from in the server's settings.`,
  exit_offline: (_name, node) =>
    `${node.charAt(0).toUpperCase()}${node.slice(1)} is offline. This comes back when it does.`,
  no_tailscale: (name, node) =>
    `Tailscale on the server isn't answering, so ${name} can't go out through ${node}. This comes back once it runs.`,
  not_set_up: (name, node) =>
    `${name} goes out through ${node}, and the server's connection to it isn't set up yet. The Tailscale setup steps say what's missing.`,
  starting: (_name, node) =>
    `The connection to ${node} is starting. Try again in a moment.`,
  unknown: (name, node) =>
    `${name} can't sign in through ${node} right now. Try again in a moment.`,
};

/** What connect::accounts::web-can-sign-in answered about a sign-in that cannot start. */
export interface NotReadyAnswer {
  readonly why?: typeof WebNotReady.Type;
  readonly route_state?: typeof WebRouteState.Type;
  readonly route?: string;
}

/**
 * Why a web sign-in cannot start, in the page's words, from connect's codes, naming the site `name`;
 * none is `other`.
 */
export const notReadyWords = (answer: NotReadyAnswer, name: string) => {
  if (answer.why === "route_unavailable" && answer.route_state !== undefined) {
    return ROUTE_NOT_UP[answer.route_state](name, exitNode(answer.route));
  }
  return (
    NOT_READY.get(answer.why ?? "other") ??
    "This sign-in cannot start right now. Try again in a moment."
  );
};

/**
 * What a write that carries a pasted value says when the console's own connection is down: it was
 * refused before anything was sent. A form that discarded the paste asks for it again.
 */
export const NOT_CONNECTED =
  "iii's console is not connected. Try again once it is.";

/**
 * Why a sign-in does not open in iii's browser, in the page's words, from connect's code
 * (connect::accounts::can-sign-in-here's and sign-in-here's `why`). `not_oauth` is no failure: an
 * MCP server's sign-in opens in a new tab on a short page of this server's, and the row says so
 * before the click. One by a code shows it on the row, which then says nothing of a tab.
 */
const NOT_HERE = new Map<typeof NotHere.Type, string>([
  [
    "moved",
    "A service this sign-in asks for has moved. Check the new address before continuing.",
  ],
  ["no_browser", "iii's browser is not running, so it opens in a new tab."],
  [
    "not_configured",
    "This server's public address isn't an https address, so it opens in a new tab.",
  ],
  [
    "unsupported",
    "iii's browser can't close a sign-in tab when it's done, so it opens in a new tab.",
  ],
  [
    "unknown",
    "iii's browser did not say whether it can open the sign-in, so it opens in a new tab.",
  ],
  [
    "no_pkce",
    "This service doesn't say its sign-in is safe to finish in iii's browser, so it opens in a new tab.",
  ],
  [
    "not_allowed",
    "iii's browser doesn't let this sign-in open there, so it opens in a new tab.",
  ],
  ["other", "It cannot open in iii's browser now, so it opens in a new tab."],
  [
    "not_oauth",
    "This sign-in opens in a new tab, on a short page that takes you through it.",
  ],
]);

/** Why a sign-in does not open in iii's browser, in the page's words. */
export const notHereWords = (why: typeof NotHere.Type | undefined): string =>
  NOT_HERE.get(why ?? "other") ??
  "It cannot open in iii's browser now, so it opens in a new tab.";

/**
 * The reasons a row says before anyone clicks: only what the person can act on or should know (the
 * browser's operator refused connect's path, connect's public address is not set up for it, the
 * service does not check PKCE), and a sign-in that is no consent page, which always opens in a new
 * tab. Anything else, such as a browser that cannot open sign-in tabs at all, leaves the row as it
 * always was: a new tab, and nothing said.
 */
const NOTED = new Set<typeof NotHere.Type>([
  "not_allowed",
  "not_configured",
  "no_pkce",
  "not_oauth",
]);

/** The row's note on why its sign-in opens in a new tab, before any click; nothing when quiet. */
export const hereNoteWords = (
  why: typeof NotHere.Type | undefined
): string | undefined =>
  why !== undefined && NOTED.has(why) ? notHereWords(why) : undefined;

/** A sign-in in iii's browser that ended without connecting, in the page's words for how. */
export const signInEndedWords = (
  name: string,
  outcome: "declined" | "failed"
) =>
  outcome === "declined"
    ? `The ${name} sign-in was declined. Nothing was changed.`
    : `The ${name} sign-in did not finish. Nothing was changed.`;

/** A sign-in in iii's browser that ran out before the person finished it (connect forgot it). */
export const signInExpired = (name: string) =>
  `The ${name} sign-in expired before it was finished. Start it again.`;

/** A renewal connect no longer knows, of an account that works either way. */
export const signInLost = (name: string) =>
  `iii lost track of this ${name} sign-in. The account is still connected. If you did not approve it, choose Sign in again in its menu.`;

/** A sign-in connect no longer knows, whose account could not be read either. */
export const signInUnread = (name: string) =>
  `iii lost track of this ${name} sign-in and couldn't check the account. Reload the page to see where it stands.`;

/** A sign-in connect heard nothing more of. Nothing says whether it finished. */
export const signInOver = (name: string) =>
  `This ${name} sign-in is no longer open. The list shows where each account stands.`;

/** connect's failures that carry no phrase, each said in the page's own words. */
const WITHOUT_PHRASE = new Map<string, string>([
  [
    "AccountNotFound",
    "That account is not connected any more. Reload the page to see the accounts there are.",
  ],
  ["NameTaken", "Another account of this sign-in already has that name."],
  [
    "UnknownService",
    "That service isn't here any more. Reload the page to see what can be connected.",
  ],
]);

const isCount = Schema.is(Schema.Int);
const carriesSaid = Schema.is(Schema.Struct({ said: SaidSpec }));

/** A failure as a call answers it: one of connect's, the console's CallFailed, or the page's own. */
export interface Failure {
  readonly _tag: string;
}

/** Whether the function called ran, and only its answer was lost or could not be read here. */
const isRan = (failure: Failure): boolean =>
  ranUnwritten(failure) ||
  (failure instanceof CallFailed && failure.code === "invalid_output");

/**
 * A failure, in words the page may show: the page's own sentence for connect's phrase or for a
 * failure without one, or the generic sentence. `name` is the name on the suite's row the call was
 * for; a read, for no suite, gives none, and a sentence that needs one is then the generic one.
 */
export const wordsFor = (failure: Failure, name?: string): string => {
  if (failure instanceof SaidHere || failure instanceof PageInputError) {
    return failure.message;
  }
  if (!carriesSaid(failure)) {
    return isRan(failure) ? RAN : (WITHOUT_PHRASE.get(failure._tag) ?? GENERIC);
  }
  const { said } = failure;
  const { count } = said.args;
  if (isCount(count) && count > 1) {
    if (said.id === "oauth-clients.remove-bound") {
      return `${count} accounts use this client. Sign them in with another client or remove them before removing this one.`;
    }
    if (said.id === "oauth-clients.id-bound") {
      return `${count} accounts use this client. Add a new client with the new ID instead.`;
    }
  }
  const plain = PLAIN.get(said.id);
  if (plain !== undefined) {
    return plain;
  }
  const named = NAMED.get(said.id);
  return named === undefined || name === undefined
    ? GENERIC
    : named(name, said);
};

/** Why a call or a read failed, in words the page may show; a defect is said generically. */
export const causeWords = <E extends Failure>(
  cause: Cause.Cause<E>,
  name?: string
): string =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => GENERIC,
    onSome: (failure) => wordsFor(failure, name),
  });

/**
 * A call's failure as the page may show and keep it: the page's own sentence (the tables above),
 * never anything that travelled with the failure, so no atom holds that either. A defect is said
 * the same way; an interruption stays one. `name` is the name on the suite's row it was for.
 */
export const inWords = <A, E extends Failure, R>(
  effect: Effect.Effect<A, E, R>,
  name?: string
) =>
  effect.pipe(
    Effect.mapError((failure) => {
      const said: Said = { message: wordsFor(failure, name) };
      if (failure instanceof SaidHere && failure.serviceNotReady === true) {
        said.serviceNotReady = true;
      }
      if (failure instanceof SaidHere && failure.open !== undefined) {
        said.open = failure.open;
      }
      if (wasRefused(failure)) {
        said.refused = true;
      }
      return new SaidHere(said);
    }),
    Effect.catchDefect(() => Effect.fail(new SaidHere({ message: GENERIC })))
  );

/** connect's reason for a sign-in whose OAuth app may lack rights it asks for. */
export const APP_LACKS_RIGHTS = "sign-in.app-lacks-rights";

// The tab can fail without an account event. Only use local sentences and the name on
// the row. The rendered reason from the attempt never reaches the page.
const ATTEMPT = new Map<string, string>([
  ...Object.entries(amazonSignInPhrases),
  ...Object.entries(deviceSignInPhrases),
  ...Object.entries(pinSignInPhrases),
  ...Object.entries(codeWords).map(
    ([key, words]) => [key, words("{{suite}}")] as const
  ),
  ...Object.entries(webAccountsPhrases).filter(([key]) =>
    key.startsWith("web-accounts.reason.")
  ),
  [
    "connecting.not-yet",
    "This service cannot be connected yet. Check the sign-in tab to see why.",
  ],
  ["check.offline", codeOffline("{{suite}}")],
  [
    "sign-in.declined",
    "Access to {{suite}} was declined. Try again to allow access.",
  ],
  [
    APP_LACKS_RIGHTS,
    "{{suite}} refused the rights this sign-in asks for. Its OAuth app may lack some of them: add them to the app, then try again.",
  ],
  [
    "sign-in.redirect-mismatch",
    "{{suite}} refused the callback address. Check the app's allowed redirect addresses.",
  ],
  [
    "sign-in.no-identity",
    "{{suite}} could not confirm which account signed in. Nothing was saved.",
  ],
  [
    "sign-in.replaced",
    "A newer sign-in for this {{suite}} account took this one's place.",
  ],
  [
    "sign-in.overtaken",
    "Another sign-in connected this {{suite}} account first, and not everything is as you chose here. Look under What it may do.",
  ],
  [
    "sign-in.removed-meanwhile",
    "The {{suite}} account was removed before the sign-in finished. Whatever else it connected is still here.",
  ],
  [
    "sign-in.unconfirmed",
    "You signed in to {{suite}}, but the connection isn't confirmed yet. Check the account in a moment. If it isn't connected, sign in again.",
  ],
  [
    "sign-in.not-completed",
    "{{suite}} did not complete the sign-in. Try again.",
  ],
  [
    "sign-in.withheld",
    "{{suite}} did not grant the access needed. Try again and allow access.",
  ],
  [
    "sign-in.not-for-account",
    "This account can't use what was ticked, so nothing was connected. Tick something else, or sign in with another account.",
  ],
  [
    "sign-in.would-turn-off",
    "{{suite}} did not allow everything the services already on need, so nothing was changed. Try again and allow everything on its page.",
  ],
  [
    "sign-in.other-site",
    "This account is already connected at another address.",
  ],
  [
    "sign-in.wrong-person",
    "Another {{suite}} account signed in. Sign out and try again.",
  ],
  [
    "sign-in.already-connected",
    "This {{suite}} account is already connected under another name.",
  ],
  [
    "sign-in.account-changed",
    "This account changed while you were signing in. Start again.",
  ],
  [
    "sign-in.renewal-lost",
    "This account changed while you were signing in. Start again.",
  ],
  [
    "sign-in.renew-no-store",
    "This account no longer has a supported marketplace. Remove it, then connect it again.",
  ],
  ["steps.ended", "This sign-in has ended. Start again."],
  [
    "steps.ended-elsewhere",
    "This sign-in continued or stopped on another page. Start again here.",
  ],
  [
    "steps.tab-gone",
    "The sign-in page did not open in the Browser. Start again.",
  ],
  ["steps.qr-too-large", "The QR code was too large to display. Try again."],
  ["steps.removed", "The {{suite}} account was removed."],
  ["steps.refused", "{{suite}} did not finish the sign-in. Start again."],
]);

const sentenceOf = (key: string, name: string) => {
  if (key === "sign-in.expired") {
    return signInExpired(name);
  }
  // The page reads only the attempt's phrase key. The account row shows the HTTP status.
  if (key === "web-accounts.reason.check-status") {
    return webAccountsPhrases["web-accounts.reason.check-refused"];
  }
  const text = ATTEMPT.get(key);
  if (text !== undefined) {
    return text
      .replaceAll("{{suite}}", () => name)
      .replaceAll("{{service}}", () => name);
  }
  return (
    PLAIN.get(key) ?? NAMED.get(key)?.(name, { args: {}, id: key }) ?? GENERIC
  );
};

/** A sign-in the site did not confirm, of an account that goes on with the one from before. */
export const OLD_WORKS =
  webAccountsPhrases["web-accounts.reason.not-confirmed-connected"];

/** What a check says that found the new sign-in no good, of an account that goes on as before. */
export const NEW_IS_NO_GOOD =
  "The new sign-in can't be used. The one from before still works.";

/** Whether a sentence says that an account's session from before still works. */
export const saysOldWorks = (problem: string) =>
  // With several accounts the message begins with which.
  problem.endsWith(OLD_WORKS) || problem.endsWith(NEW_IS_NO_GOOD);

/** A sentence that says first which account it is about. */
export const saidOf = (account: string, sentence: string) =>
  `${account} · ${sentence}`;

/** Whether a sentence says that a sign-in ran out before it was finished. */
export const saysRanOut = (problem: string, name: string) =>
  // With several accounts the message begins with which.
  problem.endsWith(signInExpired(name));

/** Whether a sentence says that the sign-in's OAuth app may lack rights. */
export const saysAppLacksRights = (problem: string, name: string) =>
  problem.endsWith(sentenceOf(APP_LACKS_RIGHTS, name));

/** Whether a sentence says that the service refused to finish a sign-in it had agreed to. */
export const saysNotCompleted = (problem: string, name: string) =>
  problem.endsWith(sentenceOf("sign-in.not-completed", name));

export const attemptWords = (
  key: string,
  name: string,
  /** Which of the row's accounts it was for, where the row has several and connect says. */
  account?: string
) =>
  account === undefined || isOwnLabel(account)
    ? sentenceOf(key, name)
    : saidOf(account, sentenceOf(key, name));
