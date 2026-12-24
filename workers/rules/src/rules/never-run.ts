// A list of functions nobody may run, whoever asks. The list is the rule's one setting.
import { defineRule, denies } from "../rule.ts";

// Asked only for the functions on its list, so every call it sees is refused.
export const neverRun = defineRule({
  decide: (call) => denies(`${call.function} is on the never-run list`),
  examples: [
    {
      call: { function: "mail::purge", kind: "agent" },
      expect: "deny",
      says: "With mail::purge on the list, an agent purging a mailbox is refused.",
      settings: { functions: ["mail::purge"] },
    },
    {
      call: { function: "mail::purge", kind: "schedule" },
      expect: "deny",
      says: "A timer purging a mailbox is refused just the same: the rule does not ask who is asking.",
      settings: { functions: ["mail::purge"] },
    },
    {
      call: { function: "mail::delete-all", kind: "program" },
      expect: "deny",
      says: "With mail::delete* on the list, every mail function whose name starts with delete is refused.",
      settings: { functions: ["mail::delete*"] },
    },
    {
      call: { function: "mail::read", kind: "agent" },
      expect: "skip",
      says: "Reading mail is not on the list, so this rule says nothing; the other rules and the defaults decide.",
      settings: { functions: ["mail::purge"] },
    },
  ],
  functions: [],
  functionsMean:
    "Refuse these functions whoever calls them, with * for any text, except calls the rules are not asked about, such as ones the approval gate allows itself or ones set to run while the rules are away.",
  modeMeans:
    "on refuses the listed functions, while watch only logs calls to them and off does not check them, both letting them run unless something else stops them.",
  id: "never-run",
  params: {},
  title: "Never run",
  help: "Refuse the functions you list to every caller the rules are asked about, whatever the other rules say.",
  sentence: "Nobody may run the functions on this list, whoever asks.",
});
