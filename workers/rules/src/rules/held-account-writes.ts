// Anything that changes something in a held account is stopped for a person, whoever asks; so is a
// write that leaves the account out while any account is held. Reads of the open accounts go
// ahead. Which accounts are which is a setting, never code.
import { Effect, Schema } from "effect";

import { continues, defineRule, holds, skips } from "../rule.ts";

const accounts = (title: string, description: string) =>
  Schema.Array(Schema.String)
    .annotate({ description, title })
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
      call: {
        account: "main",
        effect: "write",
        function: "mail::send",
        kind: "agent",
      },
      expect: "hold",
      says: "An account that calls know as main and Connections shows as home is held under either name, because both are listed.",
      settings: { heldAccounts: ["main", "home"], openAccounts: ["work"] },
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
    "Check only calls to these functions, with * for any text, so a write to a held account by any other function is not held.",
  modeMeans:
    "on holds writes to held accounts, while watch only logs them and off ignores them, both letting them run unless something else stops them.",
  id: "held-account-writes",
  params: {
    heldAccounts: accounts(
      "Accounts to hold",
      "Hold sends, changes and deletes in accounts called by exactly these names, so list both an account's fixed name and the one Connections shows, and any write that names no account while this list is not empty."
    ),
    openAccounts: accounts(
      "Accounts open for reading",
      "Let reads of accounts called by exactly these names run unasked unless another rule stops them, which matters only where reads are not already let through."
    ),
  },
  title: "Held accounts",
  help: "Hold sends, changes and deletes in the accounts you list until you decide, but not reads, nor agents' calls the approval gate already let through.",
  sentence:
    "Sending, changing or deleting in a held account is stopped for a person, whoever asks, and so is a write that leaves the account out while any account is held. Reads of an open account go ahead.",
});
