// Reads of the open accounts go ahead; anything that changes something in a held account is
// stopped for a person, whoever asks. Which accounts are which is a setting, never code.
import { Effect, Schema } from "effect";

import { continues, defineRule, holds, skips } from "../rule.ts";

const accounts = (description: string) =>
  Schema.Array(Schema.String)
    .annotate({ description })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([])));

const HOME = { heldAccounts: ["home"], openAccounts: ["work"] };

export const heldAccountWrites = defineRule({
  decide: ({ facts }, { heldAccounts, openAccounts }) => {
    const { account, effect } = facts;
    if (account === undefined) {
      return skips;
    }
    // The protecting half does not ask who is calling: every write to a held account stops.
    if (effect === "write" && heldAccounts.includes(account)) {
      return holds(`it would change something in ${account}, a held account`);
    }
    // The loosening half: reads of an open account go ahead, whoever asks.
    if (effect === "read" && openAccounts.includes(account)) {
      return continues(`it only reads ${account}, an open account`);
    }
    return skips;
  },
  examples: [
    {
      call: {
        account: "work",
        effect: "read",
        function: "mail::read",
        kind: "agent",
      },
      expect: "continue",
      says: "An agent reading the work account's mail goes ahead.",
      settings: HOME,
    },
    {
      call: {
        account: "work",
        effect: "read",
        function: "mail::read",
        kind: "schedule",
      },
      expect: "continue",
      says: "A timer reading the work account goes ahead too: open means anyone may read it.",
      settings: HOME,
    },
    {
      call: {
        account: "home",
        effect: "write",
        function: "mail::send",
        kind: "agent",
      },
      expect: "hold",
      says: "An agent sending from the home account is stopped for a person.",
      settings: HOME,
    },
    {
      call: {
        account: "home",
        effect: "write",
        function: "mail::delete",
        kind: "program",
      },
      expect: "hold",
      says: "A program deleting mail in the home account is stopped too: the rule does not ask who is asking.",
      settings: HOME,
    },
    {
      call: {
        account: "work",
        effect: "write",
        function: "mail::send",
        kind: "agent",
      },
      expect: "skip",
      says: "An agent sending from the work account: open means reading only, so this rule says nothing, and an agent's call no rule allows is stopped by default.",
      settings: HOME,
    },
    {
      call: {
        account: "home",
        effect: "read",
        function: "mail::read",
        kind: "agent",
      },
      expect: "skip",
      says: "An agent reading the home account: home is not open, so this rule says nothing, and the agent is stopped by default.",
      settings: HOME,
    },
    {
      call: { function: "mail::send", kind: "worker" },
      expect: "skip",
      says: "A send whose function does not say which account it uses is not this rule's business: the rule can only see what the function tells it.",
      settings: HOME,
    },
  ],
  functions: ["mail::*"],
  functionsMean:
    "Which functions this rule checks, by name; normally mail::*. A * stands for any run of characters. Functions not listed here are never checked by this rule.",
  id: "held-account-writes",
  params: {
    heldAccounts: accounts(
      "Accounts in which nothing may be sent, changed or deleted without a person deciding, whoever asks. Type each name exactly as the app names the account (home, not an email address); capitals count, and * does not work here. A name that matches no account does nothing."
    ),
    openAccounts: accounts(
      "Accounts anyone may read without being stopped, agents included. Same naming as above. Writing to these accounts is not opened by this."
    ),
  },
  sentence:
    "Reading an open account goes ahead; sending, changing or deleting in a held account is stopped for a person, whoever asks. It only sees calls whose function says which account it uses and whether it reads or writes.",
});
