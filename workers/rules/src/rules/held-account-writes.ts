// Anything that changes something in a held account is stopped for a person, whoever asks; so is a
// write that leaves the account out while any account is held. Reads of the open accounts go
// ahead. Which accounts are which is a setting, never code.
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
      // A write that leaves the account out goes to the service's default account, which may be
      // a held one: while any account is held, such a write waits too.
      return effect === "write" && heldAccounts.length > 0
        ? holds(
            "it would write with the service's default account, which may be a held one"
          )
        : skips;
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
      call: { effect: "write", function: "mail::send", kind: "worker" },
      expect: "hold",
      says: "A send that leaves the account out goes from the service's default account, which may be a held one, so while any account is held it waits for a person too.",
      settings: HOME,
    },
    {
      call: { effect: "write", function: "mail::send", kind: "worker" },
      expect: "skip",
      says: "With no account held, a send that leaves the account out is not this rule's business.",
      settings: { heldAccounts: [], openAccounts: [] },
    },
    {
      call: {
        account: "work",
        effect: "write",
        function: "mail::send",
        kind: "agent",
      },
      expect: "skip",
      says: "An agent sending from the work account: open means reading only, so this rule says nothing, and an agent's call no rule allows waits for a person by default.",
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
      says: "An agent reading the home account: this rule says nothing about reads of a held account, and reads-go-ahead lets it through. Holding an account stops its writes, not its reads.",
      settings: HOME,
    },
  ],
  functions: ["mail::*"],
  functionsMean:
    "Which functions this rule checks, by name; normally mail::*. A * stands for any run of characters. Functions not listed here are never checked by this rule.",
  id: "held-account-writes",
  params: {
    heldAccounts: accounts(
      "Accounts in which nothing may be sent, changed or deleted without a person deciding, whoever asks. Type each name exactly as the app names the account (home, not an email address); capitals count, and * does not work here. A name that matches no account does nothing. While any account is held, a write that leaves the account out waits too."
    ),
    openAccounts: accounts(
      "Accounts whose reads go ahead even where reads-go-ahead is off or does not cover the function. While reads-go-ahead covers a function, every read of it goes ahead anyway, held account or not. Same naming as above; writing to these accounts is not opened by this."
    ),
  },
  title: "Held accounts",
  sentence:
    "Sending, changing or deleting in a held account is stopped for a person, whoever asks, and so is a write that leaves the account out while any account is held. Reads of an open account go ahead.",
});
