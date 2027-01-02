/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Who may push to a project's branches and merge into them: the rules that protect a branch, or all of a
// pattern. A rule is shared by everybody who works there, so each change asks first, and says what the
// other rules that match the same branches make of it.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  allowedBy,
  covers,
  forces,
  isMore,
  loosened,
  looser,
  stillForced,
} from "../branch-rules.ts";
import {
  FORCE,
  FREED,
  GETS_VARIABLES,
  LOSES_VARIABLES,
  NO_FORCE,
  OPENS,
  OPENS_DEFAULT,
  OPENS_MOST,
  SPREADS,
} from "../phrases.ts";
import { ending, GITLAB } from "../said.ts";
import { fitted, whole } from "../words.ts";
import type { Phrase, Say } from "../words.ts";
import { asking, AskFailure, split } from "./asking.ts";
import { NotOffered, Refusal } from "./planned.ts";
import {
  account,
  NamedProject,
  optional,
  PlainRef,
  ProjectId,
} from "./shapes.ts";

export const Allowed = Schema.Literals([
  "nobody",
  "administrators",
  "maintainers",
  "developers",
]);
export type Allowed = typeof Allowed.Type;

const rights = {
  allow_force_push: Schema.Boolean.annotate({
    description: "Whether who may push may also force push.",
  }),
  merge: Allowed.annotate({
    description:
      "Who may merge into it: that role and those above. Who may push may merge too.",
  }),
  push: Allowed.annotate({
    description: "Who may push to it: that role and those above.",
  }),
};
const Pattern = PlainRef.annotate({
  description:
    "A branch's plain name, or a pattern where * stands for any characters, such as release/*.",
});

export const BranchRule = Schema.Struct({
  ...rights,
  lets_in_others: Schema.Boolean.annotate({
    description:
      "Whether it also names people, groups, deploy keys or roles of this GitLab's own.",
  }),
  name: Schema.NonEmptyString,
  of_group: Schema.Boolean.annotate({
    description: "The group's, which a project cannot change.",
  }),
});
export type BranchRule = typeof BranchRule.Type;

/** The project's own rule of that name, with what only a person can put back. */
export const OwnRule = Schema.Struct({
  ...BranchRule.fields,
  code_owners: Schema.Boolean.annotate({
    description: "Whether code owners have to agree.",
  }),
  is_plain: Schema.Boolean.annotate({
    description:
      "Whether it can be changed here: one role for pushing, one for merging, and nothing besides.",
  }),
});
export type OwnRule = typeof OwnRule.Type;

const OTHERS =
  "Every other rule that matches some of the same branches, the group's too, as gitlab::branch::rules gives them in other_rules. The person reads what they make of it, and nothing changes when they are others.";

export const viewRules = defineFunction({
  title: "Show what protects a branch",
  description:
    "Reads what protects a GitLab branch, or a pattern of branches: the project's own rule of exactly that name, and every other rule that matches some of the same branches. When several match, the most permissive counts, so read it before protecting, changing or unprotecting one.",
  error: Refusal,
  id: "gitlab::branch::rules",
  input: Schema.Struct({ account, name: Pattern, project: ProjectId }),
  output: Schema.Struct({
    covers_default: Schema.Boolean.annotate({
      description: "Whether it matches the project's default branch.",
    }),
    has_branches: optional(
      Schema.Boolean,
      "Whether any branch matches it today: a pattern with a slip in it protects nothing, so tell the person when it is false. Left out when there are too many to tell, or GitLab does not say."
    ),
    other_rules: Schema.Array(BranchRule),
    rule: Schema.NullOr(OwnRule).annotate({
      description: "The project's own rule of that name; null for none.",
    }),
  }),
  readOnly: true,
});

const RuleFailure = Schema.Union([AskFailure, NotOffered]);
const which = {
  account,
  covers_default: Schema.Boolean.annotate({
    description:
      "Whether it matches the default branch, as gitlab::branch::rules says. The person reads it, and nothing changes when it is otherwise.",
  }),
  name: Pattern,
  other_rules: Schema.Array(BranchRule).annotate({ description: OTHERS }),
  project: NamedProject,
};
const now = {
  allow_force_push_now: Schema.Boolean,
  merge_now: Allowed,
  push_now: Allowed.annotate({
    description:
      "With merge_now and allow_force_push_now, the rule as gitlab::branch::rules gives it now. The person reads it, and nothing changes when it is otherwise.",
  }),
};
interface Now {
  readonly allow_force_push_now: boolean;
  readonly merge_now: Allowed;
  readonly push_now: Allowed;
}
interface Which {
  readonly covers_default: boolean;
  readonly name: string;
  readonly project: string;
}
interface Rights {
  readonly allow_force_push: boolean;
  readonly merge: Allowed;
  readonly push: Allowed;
}

const PEOPLE: Readonly<Record<Allowed, Phrase>> = {
  administrators: { brief: "admins", full: "administrators", spare: "admins" },
  developers: {
    brief: "Developers+",
    full: "Developers and up",
    small: "Developers+",
  },
  maintainers: {
    brief: "Maintainers+",
    full: "Maintainers and up",
    small: "Maintainers+",
  },
  nobody: { brief: "nobody", full: "nobody" },
};
/** Who may merge, with whoever may push where that is more. */
const mergeSaid = (say: Say, { merge, push }: Rights) =>
  isMore(push, merge)
    ? `${say(PEOPLE[merge])}${say({ brief: " (+who pushes)", full: " (and who may push)" })}`
    : say(PEOPLE[merge]);

const isPattern = (name: string) => name.includes("*");
/** Which branches, of which project, and whether the default one is among them. */
const ofWhich = (say: Say, { covers_default, name, project }: Which) => {
  const branches = `${whole(name)} of ${say(GITLAB)}${project}`;
  if (!covers_default) {
    return branches;
  }
  const full = `, ${isPattern(name) ? "with the" : "its"} default branch`;
  return `${branches}${say({ brief: " (default)", full, small: " (default branch)" })}`;
};
/** That a pattern holds for what is made later too, which protecting it is for. */
const laterToo = (say: Say, name: string) =>
  isPattern(name)
    ? say({ brief: " (new ones too)", full: " (new branches too)" })
    : "";

/** The most rules a line names. */
const NAMED = 3;
const rulesSaid = (rules: readonly BranchRule[]) => {
  const names = rules
    .slice(0, NAMED)
    .map(
      ({ name, of_group }) => `${of_group ? "the group's " : ""}${whole(name)}`
    );
  const more = rules.length - names.length;
  return `${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
};
/** What each of the other rules and this one make of each other, in the order a line says it. */
const between = (
  rule: BranchRule,
  others: readonly BranchRule[],
  was?: BranchRule
) => [
  {
    brief: "LOOSENED",
    full: (names: string) =>
      `This LOOSENS what ${names} protects: the most permissive rule counts`,
    rules: loosened(rule, others, was),
    spare: "LOOSENED by this",
  },
  {
    brief: "ALLOWS MORE",
    full: (names: string) =>
      `Where ${names} matches too, that still allows more`,
    rules: looser(rule, others),
    spare: "still allows more",
  },
  {
    brief: "KEEPS FORCE PUSH ON",
    full: (names: string) =>
      `Where ${names} matches too, force pushes stay allowed`,
    rules: stillForced(rule, others),
    spare: "still allows force pushes",
  },
];
/**
 * What the other rules make of one: which it opens further, and which open it further. A short line names
 * each of them once, with all that is to say of it.
 */
const amongOthers = (
  rule: BranchRule,
  others: readonly BranchRule[],
  was?: BranchRule
): Phrase | false => {
  const facts = between(rule, others, was).filter(
    ({ rules }) => rules.length > 0
  );
  if (facts.length === 0) {
    return false;
  }
  const alike = (how: "brief" | "spare", and: string) => {
    const by = new Map<string, BranchRule[]>();
    for (const one of others) {
      const said = facts
        .filter(({ rules }) => rules.includes(one))
        .map((fact) => fact[how])
        .join(and);
      if (said !== "") {
        by.set(said, [...(by.get(said) ?? []), one]);
      }
    }
    return [...by].map(([said, rules]) =>
      `${rulesSaid(rules)}: ${said}`.replace(/^t/u, "T")
    );
  };
  return {
    brief: alike("brief", "+").join(", "),
    full: facts.map(({ full, rules }) => full(rulesSaid(rules))).join(". "),
    spare: alike("spare", ", ").join(". "),
  };
};
/** For a line without room: what fills it is there already, so the caller can say nothing shorter. */
const inGitLab = ({
  other_rules,
}: {
  readonly other_rules: readonly BranchRule[];
}) =>
  `the project's path and ${other_rules.length > 0 ? "its other rules" : "the branch's name"} leave no room: a person does it in GitLab, under Settings, Repository, Branch rules`;
const asRule = (name: string, given: Rights): BranchRule => ({
  allow_force_push: given.allow_force_push,
  lets_in_others: false,
  merge: given.merge,
  name,
  of_group: false,
  push: given.push,
});

const outcome = {
  rule: optional(OwnRule, "The rule as GitLab has it after."),
  why_not: optional(Schema.String, "Why it is not, in words, when it is not."),
};

export const {
  contract: protectBranchAny,
  describe: describeProtectBranchAny,
  own: protectBranch,
} = split({
  title: "Protect a branch",
  description:
    "Protects a branch of a GitLab project, or every branch of a pattern: says who may push to it and who may merge into it. It fails when the project has a rule of that name: change that. It is done only when the answer's protected is true. The rule stays for what comes later: a schedule, trigger, runner or protected variable that is set up or turned on afterwards, CI/CD itself too, finds the branch protected. With push nobody it stops the person's own pushes too, and those of deploy keys and jobs, on every branch it matches, and taking it off asks.",
  fails: NotOffered,
  id: "gitlab::branch::protect",
  input: Schema.Struct({ ...which, ...rights }),
  line: ({ account: as, other_rules, ...call }) =>
    fitted(
      (_, say) =>
        `Protect ${ofWhich(say, call)}${laterToo(say, call.name)}. Push: ${say(PEOPLE[call.push])}. Merge: ${mergeSaid(say, call)}${ending(say, call.allow_force_push ? FORCE : NO_FORCE, amongOthers(asRule(call.name, call), other_rules), GETS_VARIABLES)}`,
      as
    ),
  output: Schema.Struct({ protected: Schema.Boolean, ...outcome }),
  shorter: inGitLab,
  when: "no other rule matches any of the same branches, now or by its pattern (the most permissive one counts, so a new one could open what another keeps closed), the project has a commit and is no pull mirror, and no pipeline can run on those branches or the default one: CI/CD is off in the project, or there is no configuration on them, no Auto DevOps and no pipeline ever ran",
});

/**
 * Something as it becomes, with what it was where that is another. A short line leaves out that the rest is
 * as before: where it says no `was`, nothing changes.
 */
const instead = (say: Say, to: string, was: string) =>
  to === was
    ? `${to}${say({ brief: "", full: ", as before", spare: "" })}`
    : say({
        brief: `${to} (WAS ${was})`,
        full: `${to} instead of ${was}`,
        spare: `${to} (was ${was})`,
      });

export const { contract: changeRule, describe: describeChangeRule } = asking({
  title: "Change who may change a branch",
  description:
    "Changes who may push to a protected branch of a GitLab project or merge into it, or whether they may force push. Give all three, those that stay as they are too. It is done only when the answer's changed is true: some GitLabs change a role only on their own page.",
  error: RuleFailure,
  id: "gitlab::branch::change-protection",
  input: Schema.Struct({ ...which, ...rights, ...now }),
  line: ({ account: as, other_rules, ...call }) => {
    const was: Rights = {
      allow_force_push: call.allow_force_push_now,
      merge: call.merge_now,
      push: call.push_now,
    };
    return fitted(
      (_, say) =>
        `Change the protection of ${ofWhich(say, call)}. Push: ${instead(say, say(PEOPLE[call.push]), say(PEOPLE[was.push]))}. Merge: ${instead(say, mergeSaid(say, call), mergeSaid(say, was))}. Force push: ${instead(say, call.allow_force_push ? "yes" : "no", was.allow_force_push ? "yes" : "no")}${ending(say, amongOthers(asRule(call.name, call), other_rules, asRule(call.name, was)))}`,
      as
    );
  },
  output: Schema.Struct({
    before: OwnRule,
    changed: Schema.Boolean,
    ...outcome,
  }),
  shorter: inGitLab,
  wrong: (call) =>
    call.push === call.push_now &&
    call.merge === call.merge_now &&
    call.allow_force_push === call.allow_force_push_now
      ? "it changes nothing: give another push, merge or allow_force_push"
      : undefined,
});

/** What a branch is left with once its rule is gone. */
const left = (
  { covers_default, name }: Which,
  others: readonly BranchRule[],
  say: Say
): readonly (Phrase | false)[] => {
  const still = allowedBy(others, name);
  if (still === undefined) {
    const opened = isPattern(name) ? OPENS_MOST : OPENS_DEFAULT;
    return [
      covers_default ? opened : OPENS,
      others.length > 0 && {
        brief: `RULE ${rulesSaid(others)} STAYS`,
        full: `Not where ${rulesSaid(others)} matches, which still protects those`,
        small: `Rule ${rulesSaid(others)} stays`,
        spare: `Not where ${rulesSaid(others)} matches`,
      },
      LOSES_VARIABLES,
      FREED,
    ];
  }
  const push = say(PEOPLE[still.push]);
  const merge = say(PEOPLE[still.merge]);
  const force = forces(still) ? ", force push" : "";
  const named = others.some(
    (rule) => rule.lets_in_others && covers(rule.name, name)
  )
    ? say({ brief: ", some by name", full: ", and some people by name" })
    : "";
  return [
    {
      brief: `STILL PROTECTED: push${force} ${push}, merge ${merge}${named}`,
      full: `Other rules still protect it: push${force} ${push}, merge ${merge}${named}`,
      spare: `Still protected by others: push${force} ${push}, merge ${merge}${named}`,
    },
    SPREADS,
  ];
};

export const { contract: unprotectBranch, describe: describeUnprotectBranch } =
  asking({
    title: "Stop protecting a branch",
    description:
      "Takes a GitLab project's own rule off a branch or a pattern. Where no other rule matches, every Developer and up can then push to it, force push and delete it, but for the default branch, which nobody can delete. The answer's before is what gitlab::branch::protect takes for the two roles and force push; what hangs on the rule besides (approval rules, status checks, a squash setting) is not put back by that.",
    error: RuleFailure,
    id: "gitlab::branch::unprotect",
    input: Schema.Struct({ ...which, ...now }),
    line: ({
      account: as,
      other_rules,
      ...call
    }: Which &
      Now & {
        readonly account?: string;
        readonly other_rules: readonly BranchRule[];
      }) =>
      fitted((_, say) => {
        // What is open then names the default branch itself, where a pattern has it in it.
        const isSaidLater =
          isPattern(call.name) &&
          allowedBy(other_rules, call.name) === undefined;
        const was: Rights = {
          allow_force_push: call.allow_force_push_now,
          merge: call.merge_now,
          push: call.push_now,
        };
        const push = say(PEOPLE[was.push]);
        const merge = mergeSaid(say, was);
        const both = `push ${push}, merge ${merge}`;
        // One word for both roles where they are the same.
        const roles =
          push === merge
            ? say({
                brief: `push+merge ${push}`,
                full: both,
                spare: both,
                small: `push+merge ${push}`,
              })
            : both;
        const until = say({
          brief: "WAS ",
          full: "Until now: ",
          small: "Was: ",
        });
        return `Unprotect ${ofWhich(say, isSaidLater ? { ...call, covers_default: false } : call)}. ${until}${roles}${was.allow_force_push ? ", force push" : ""}${ending(say, ...left(call, other_rules, say))}`;
      }, as),
    output: Schema.Struct({ before: OwnRule, unprotected: Schema.Boolean }),
    shorter: inGitLab,
  });
