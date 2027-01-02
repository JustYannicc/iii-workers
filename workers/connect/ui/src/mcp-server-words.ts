// Only the code of a refusal is for the page. Neither the worker's message nor a
// server's answer belongs beside an address someone may have pasted a key into.
import type { McpServerRefused } from "../../src/contracts.ts";
import { CANT_CHECK } from "./mcp-accounts.ts";

export const EXAMPLE = "https://mcp.example.com/mcp";
export const WILL_ASK = "Agents will ask you every time they use it.";
export const ASKS = "Agents ask you every time they use it.";
export const NO_SIGN_IN = "Added. It needs no sign-in.";
export const NEEDS_KEY =
  "Added, but it needs a key. Put it in on its settings.";
export const NO_ANSWER =
  "Couldn't tell whether it was added. Look at the list in a moment.";
export const FAILED_START =
  "The sign-in couldn't be started. Try again in a moment.";
export const NOT_THROUGH = "That didn't go through. Try again in a moment.";

const REFUSALS: Readonly<Record<McpServerRefused["code"], string>> = {
  address_invalid: `That isn't an address. It looks like ${EXAMPLE}.`,
  // check-public: allow-next-line the period ends the sentence after the scheme
  not_https: "The address has to start with https://.",
  private_address:
    "That address is inside a private network. Only public ones can be added here.",
  key_in_address: "There's a key in that address. Add it without the key.",
  known_service:
    "This service has its own place on this page. Connect it there.",
  already_there: "This server is already in the list.",
  name_taken: "Another server already uses the name this one would get.",
  guard_missing: "Servers can't be added here yet.",
  not_yet: "Adding servers isn't switched on here.",
  guard_refused:
    "There's already a rule for this server, so it can't be added here.",
  cant_check: CANT_CHECK,
  changed:
    "Something changed in the meantime. Look at it again, then try once more.",
  not_added: "It wasn't added. Nothing was changed.",
  incomplete:
    "It stopped halfway. Look for the server in the list to finish adding it or remove it.",
};

export const serverRefusal = (code: McpServerRefused["code"]): string =>
  REFUSALS[code];

export const removalQuestion = (host: string): string =>
  `This signs ${host} out and removes it here. Agents can't use it any more.`;

export const dismissed = (host: string): string => `Dismissed ${host}.`;

// Keep the attribution on one line of plain text, including when a chat has a name of its own.
const plain = (words: string) =>
  words
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "")
    .trim();

const PREVIEW = 200;

export const agentWords = ({
  by,
  name,
  why,
}: {
  readonly by?: string;
  readonly name: string;
  readonly why: string;
}) => {
  const full = `${plain(by ?? "") || "An agent"} calls it "${plain(name)}" and says: "${plain(why)}"`;
  const letters = Array.from(
    new Intl.Segmenter().segment(full),
    ({ segment }) => segment
  );
  return {
    full,
    short:
      letters.length > PREVIEW
        ? `${letters.slice(0, PREVIEW).join("")}…`
        : full,
  };
};

/** The browser keeps international host names in their ASCII form. */
export const signInSite = (address: string) => {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  return url?.protocol === "https:" && !url.username && !url.password
    ? url
    : undefined;
};
