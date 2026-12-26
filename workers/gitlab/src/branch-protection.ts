// The rules that protect branches, read, and changed once the person approved exactly this call. Every rule
// that matches some of the same branches is read again first, since the most permissive one counts.
import { given, UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { isString } from "effect/Predicate";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { covers, isMore, overlaps } from "./branch-rules.ts";
import {
  changeRule,
  maybe,
  NotOffered,
  NotWhatWasApproved,
  Project,
  protectBranch,
  protectBranchAny,
  unprotectBranch,
  viewRules,
} from "./contracts.ts";
import type { Allowed, BranchRule, OwnRule } from "./contracts.ts";
import { heldTo } from "./held.ts";
import { noneRunsOn } from "./no-pipeline.ts";
import { inOwn, orUnknown } from "./own.ts";
import type { Condition } from "./own.ts";
import { below, change, everyPage, get, projectAt } from "./requests.ts";
import { note, service } from "./service.ts";

const LEVELS: readonly (readonly [level: number, Allowed])[] = [
  [0, "nobody"],
  [60, "administrators"],
  [40, "maintainers"],
  [30, "developers"],
];
const levelOf = (allowed: Allowed) =>
  LEVELS.find(([, one]) => one === allowed)?.[0] ?? 0;

const Access = Schema.Struct({
  access_level: maybe(Schema.Int),
  access_level_description: maybe(Schema.String),
  deploy_key_id: maybe(Schema.Int),
  group_id: maybe(Schema.Int),
  id: Schema.optionalKey(Schema.Int),
  member_role_id: maybe(Schema.Int),
  user_id: maybe(Schema.Int),
});
const Rule = Schema.Struct({
  allow_force_push: maybe(Schema.Boolean),
  code_owner_approval_required: maybe(Schema.Boolean),
  inherited: maybe(Schema.Boolean),
  merge_access_levels: Schema.Array(Access),
  name: Schema.String,
  push_access_levels: Schema.Array(Access),
  unprotect_access_levels: maybe(Schema.Array(Access)),
});

/**
 * What GitLab calls a role in a rule. A group or a key the account may not see has no id either, and a
 * level of its own, so its words alone tell it from a role.
 */
const ROLES = new Set([
  "Developers + Maintainers",
  "Instance admins",
  "Maintainers",
  "No one",
]);
const isRole = (access: typeof Access.Type) =>
  [
    access.deploy_key_id,
    access.group_id,
    access.member_role_id,
    access.user_id,
  ].every((id) => (id ?? null) === null) &&
  ROLES.has(access.access_level_description ?? "");

/** The most a list of roles lets in: none lets nobody in. */
const allowedOf = (levels: readonly (typeof Access.Type)[]) => {
  let all: Allowed = "nobody";
  for (const access of levels.filter(isRole)) {
    const found = LEVELS.find(([level]) => level === access.access_level)?.[1];
    if (found !== undefined && isMore(found, all)) {
      all = found;
    }
  }
  return all;
};

const asRule = (rule: typeof Rule.Type): BranchRule => ({
  allow_force_push: rule.allow_force_push === true,
  lets_in_others: [
    ...rule.push_access_levels,
    ...rule.merge_access_levels,
  ].some((access) => !isRole(access)),
  merge: allowedOf(rule.merge_access_levels),
  name: rule.name,
  of_group: rule.inherited === true,
  push: allowedOf(rule.push_access_levels),
});
/** Whether only maintainers and up take it off, which is what a rule made here gets. */
const isOrdinary = (levels: (typeof Rule.Type)["unprotect_access_levels"]) =>
  (levels ?? []).length === 0 ||
  (levels?.length === 1 &&
    levels.every(
      (access) =>
        isRole(access) && access.access_level === levelOf("maintainers")
    ));
/** Whether a list is one role that can be changed in its place, which needs its id; none lets nobody in. */
const isOne = (levels: readonly (typeof Access.Type)[]) =>
  levels.length <= 1 && levels.every(({ id }) => id !== undefined);
const asOwn = (rule: typeof Rule.Type): OwnRule => {
  const code_owners = rule.code_owner_approval_required === true;
  const plain = asRule(rule);
  return {
    ...plain,
    code_owners,
    is_plain:
      !plain.lets_in_others &&
      !code_owners &&
      isOne(rule.push_access_levels) &&
      isOne(rule.merge_access_levels) &&
      isOrdinary(rule.unprotect_access_levels),
  };
};

const rulesAt = (project: string) =>
  below(projectAt(project), "/protected_branches");
const ruleAt = (project: string, name: string) =>
  below(rulesAt(project), "/{name}", { name });

/** The most rules GitLab lists of a project: it leaves out any more without a word. */
const LISTED = 100;
const TOO_MANY = {
  capability: "Reading a project with 100 rules for branches or more",
  reason:
    "GitLab lists 100 and leaves out the others without a word, so what they allow cannot be told.",
  route:
    "a person doing it in GitLab, under Settings, Repository, Branch rules.",
};
const NOT_PLAIN = {
  capability: "Changing a rule for branches that is more than two roles",
  reason:
    "it names people, groups, keys or several roles, asks code owners, or says who may take it off, which protecting it again would not bring back.",
  route:
    "a person doing it in GitLab, under Settings, Repository, Branch rules.",
};

/** The project's own rule of a name, the others that match some of its branches, and the default branch. */
const rulesOf = Effect.fnUntraced(function* rulesOf(
  account: string | undefined,
  project: string,
  name: string
) {
  const { default_branch } = yield* get(account, projectAt(project), Project);
  const all = yield* get(account, rulesAt(project), Schema.Array(Rule), {
    per_page: LISTED,
  });
  if (all.length >= LISTED) {
    return yield* new NotOffered(TOO_MANY);
  }
  const own = all.find((one) => one.name === name && one.inherited !== true);
  return {
    covers_default: isString(default_branch) && covers(name, default_branch),
    other_rules: all
      .filter((one) => one !== own && overlaps(one.name, name))
      .map(asRule),
    own,
  };
});

/**
 * The longest part of a pattern without a star: whatever matches the pattern holds it. GitLab reads a `$`
 * or a `^` in a search as more than itself, so with one in it all branches are looked at.
 */
const longestPart = (pattern: string) => {
  const part = pattern
    .split("*")
    .toSorted((one, other) => other.length - one.length)
    .at(0);
  return part === "" || part?.match(/[$^]/u) ? undefined : part;
};
/** Whether any branch matches today; undefined when GitLab does not say, or there are too many to tell. */
const hasBranches = (
  account: string | undefined,
  project: string,
  name: string
) =>
  everyPage(
    account,
    below(projectAt(project), "/repository/branches"),
    Schema.Struct({ name: Schema.String }),
    { search: longestPart(name) }
  ).pipe(
    orUnknown,
    Effect.map((found) => {
      const isThere = found?.items.some((one) => covers(name, one.name));
      return isThere === false && found?.more === true ? undefined : isThere;
    })
  );

export const viewRulesLive = implement(
  viewRules,
  ({ account, name, project }) =>
    Effect.gen(function* view() {
      yield* note({ project });
      const { own, ...found } = yield* rulesOf(account, project, name);
      const has_branches = yield* hasBranches(account, project, name);
      return {
        ...found,
        rule: own === undefined ? null : asOwn(own),
        ...given({ has_branches }),
      };
    })
);

/** Rules as one text, whichever order they came in. */
const same = (rules: readonly BranchRule[]) =>
  JSON.stringify(
    rules
      .map((one) => [
        one.name,
        one.of_group,
        one.push,
        one.merge,
        one.allow_force_push,
        one.lets_in_others,
      ])
      .map((one) => JSON.stringify(one))
      .toSorted()
  );

interface Read {
  readonly account?: string | undefined;
  readonly covers_default: boolean;
  readonly name: string;
  readonly other_rules: readonly BranchRule[];
  readonly project: string;
}
/** What the person read of the default branch and the other rules still holds. Hands on the rule itself. */
const isAsRead = Effect.fnUntraced(function* isAsRead(call: Read) {
  const { covers_default, other_rules, own } = yield* rulesOf(
    call.account,
    call.project,
    call.name
  );
  yield* heldTo("project", covers_default === call.covers_default);
  yield* heldTo("branch rule", same(other_rules) === same(call.other_rules));
  return own;
});
interface Now {
  readonly allow_force_push_now: boolean;
  readonly merge_now: Allowed;
  readonly push_now: Allowed;
}
/** The same for the project's own rule, which has to be there, as it was read, and simple enough to put back. */
const isRule = Effect.fnUntraced(function* isRule(call: Now & Read) {
  const own = yield* isAsRead(call);
  if (own === undefined) {
    return yield* new NotWhatWasApproved({
      reason: "not_found",
      what: "branch rule",
    });
  }
  const before = asOwn(own);
  if (!before.is_plain) {
    return yield* new NotOffered(NOT_PLAIN);
  }
  yield* heldTo(
    "branch rule",
    before.push === call.push_now &&
      before.merge === call.merge_now &&
      before.allow_force_push === call.allow_force_push_now
  );
  return { before, own };
});

type Asked = Pick<BranchRule, "allow_force_push" | "merge" | "push">;
const PARTS = [
  ["push", ({ push }: Asked) => push],
  ["merge", ({ merge }: Asked) => merge],
  [
    "force push",
    ({ allow_force_push }: Asked) => (allow_force_push ? "yes" : "no"),
  ],
] as const;
const partsSaid = (parts: readonly (typeof PARTS)[number][], rule: Asked) =>
  parts.map(([name, of]) => `${name} ${of(rule)}`).join(", ");

/**
 * Whether GitLab's answer is the rule that was asked for. Where it is not, what is as it was asked and what
 * is not: a rule taken by half can be more open than anybody approved, so it is never called unchanged.
 */
const became = (answer: typeof Rule.Type, asked: Asked, before?: Asked) => {
  const rule = asOwn(answer);
  const other = PARTS.filter(([, of]) => of(rule) !== of(asked));
  if (other.length === 0 && !rule.lets_in_others) {
    return { isDone: true, rule };
  }
  const changed = PARTS.filter(
    ([, of]) => before !== undefined && of(rule) !== of(before)
  );
  const did =
    changed.length === 0
      ? ""
      : ` What did change: ${partsSaid(changed, rule)}.`;
  const named = rule.lets_in_others ? " It also names others." : "";
  return {
    isDone: false,
    rule,
    why_not: `GitLab took it, and the rule is not what was asked for${other.length === 0 ? "" : `: ${partsSaid(other, rule)}`}.${named}${did} Some GitLabs change a role only on their own page, under Settings, Repository, Branch rules, and a security policy can forbid force pushes.`,
  };
};

/** Protects it, once no rule of that name is there and the others are the ones that were read. */
const protecting = (call: typeof protectBranch.input.Type) =>
  Effect.gen(function* protect() {
    const { account, allow_force_push, merge, name, project, push } = call;
    yield* note({ merge, project, push });
    const own = yield* isAsRead(call);
    yield* heldTo("branch rule", own === undefined, "other_state");
    const answer = yield* change({
      account,
      body: {
        allow_force_push,
        merge_access_level: levelOf(merge),
        name,
        push_access_level: levelOf(push),
      },
      method: "POST",
      ...rulesAt(project),
    }).pipe(service.as(Rule));
    const { isDone, ...outcome } = became(answer, call);
    return { protected: isDone, ...outcome };
  });

/**
 * No other rule matches any of the same branches. Alone a rule only closes: without one every Developer
 * pushes, force pushes and deletes. Beside another it can open what that keeps closed.
 */
const noneBeside =
  (name: string): Condition =>
  ({ account, id }) =>
    get(account, rulesAt(id), Schema.Array(Rule), { per_page: LISTED }).pipe(
      orUnknown,
      Effect.map((rules) =>
        rules !== undefined &&
        rules.length < LISTED &&
        !rules.some(
          (one) =>
            (one.name !== name || one.inherited === true) &&
            overlaps(one.name, name)
        )
          ? undefined
          : "another rule may match some of the same branches, and the most permissive one counts"
      )
    );

/**
 * The project has a commit. With the first one GitLab protects the default branch by the settings of who
 * the project belongs to, but not where it has a rule already, which can then leave it more open.
 */
const hasCommits: Condition = ({ place }) =>
  Effect.succeed(
    place.empty_repo === false
      ? undefined
      : "this project may be empty, and GitLab protects its default branch by itself with the first commit, but not beside another rule"
  );
/** No pull mirror, which may bring along only the branches that are protected. */
const noMirror: Condition = ({ place }) =>
  Effect.succeed(
    place.mirror === true
      ? "this project is a pull mirror, which may bring this branch along once it is protected"
      : undefined
  );

export const protectBranchLive = implement(protectBranch, (input) =>
  inOwn(
    protectBranchAny,
    input,
    noneBeside(input.name),
    hasCommits,
    noMirror,
    noneRunsOn((branch) => covers(input.name, branch))
  ).pipe(Effect.flatMap(protecting))
);
export const protectBranchAnyLive = implement(protectBranchAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(protectBranchAny);
    return yield* protecting(input);
  })
);

/**
 * A role in the place of the one a rule has, by that one's own id. A GitLab that does not change roles
 * passes over it, where taking the old one away and adding another would leave the rule without any.
 */
const inPlace = (
  had: readonly (typeof Access.Type)[],
  was: Allowed,
  allowed: Allowed
) =>
  allowed === was
    ? undefined
    : [given({ access_level: levelOf(allowed), id: had[0]?.id })];

/** One change of a rule, and the rule GitLab answers with. */
const patching = Effect.fnUntraced(function* patching(
  { account, name, project }: Pick<Read, "account" | "name" | "project">,
  body: {
    readonly allow_force_push?: boolean;
    readonly allowed_to_merge?: ReturnType<typeof inPlace>;
    readonly allowed_to_push?: ReturnType<typeof inPlace>;
  }
) {
  const answer = yield* change({
    account,
    body,
    method: "PATCH",
    ...ruleAt(project, name),
  }).pipe(service.as(Rule));
  if (answer.name !== name) {
    return yield* new UnexpectedAnswer({
      reason: "GitLab answered with the rule of another branch",
      service: "GitLab",
    });
  }
  return answer;
});

export const changeRuleLive = implement(changeRule, (call) =>
  Effect.gen(function* update() {
    yield* requirePersonApproval(changeRule);
    const { allow_force_push, merge, project, push } = call;
    yield* note({ merge, project, push });
    const { before, own } = yield* isRule(call);
    const roles = given({
      allowed_to_merge: inPlace(own.merge_access_levels, before.merge, merge),
      allowed_to_push: inPlace(own.push_access_levels, before.push, push),
    });
    // A GitLab that passes over roles takes force pushes all the same. So they are turned on only once
    // the roles are the ones that were approved; turned off they can go along.
    const isApart =
      allow_force_push &&
      !before.allow_force_push &&
      Object.keys(roles).length > 0;
    const answer = yield* patching(
      call,
      isApart ? roles : { ...roles, allow_force_push }
    );
    if (!isApart) {
      const { isDone, ...outcome } = became(answer, call, before);
      return { before, changed: isDone, ...outcome };
    }
    const first = became(answer, { ...call, allow_force_push: false }, before);
    if (!first.isDone) {
      const { isDone, ...outcome } = first;
      return { before, changed: isDone, ...outcome };
    }
    const forced = yield* patching(call, { allow_force_push }).pipe(
      Effect.option
    );
    if (forced._tag === "None") {
      return {
        before,
        changed: false,
        rule: first.rule,
        why_not:
          "The roles are the ones that were asked for. That force pushes are on as well is not confirmed: read the rule with gitlab::branch::rules.",
      };
    }
    const { isDone, ...outcome } = became(forced.value, call, before);
    return { before, changed: isDone, ...outcome };
  })
);

export const unprotectBranchLive = implement(unprotectBranch, (call) =>
  Effect.gen(function* unprotect() {
    yield* requirePersonApproval(unprotectBranch);
    const { account, name, project } = call;
    yield* note({ project });
    const { before } = yield* isRule(call);
    yield* change({
      account,
      method: "DELETE",
      ...ruleAt(project, name),
    });
    return { before, unprotected: true };
  })
);
