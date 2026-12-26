// What the rules that protect branches allow together. A branch can match several, the group's too, and
// GitLab lets through whoever any one of them lets through, so a new rule can open what another one
// keeps closed: https://docs.gitlab.com/user/project/repository/branches/protection_rules/
// Nothing here asks GitLab, so what a person reads and what is held afterwards come from the same facts.
import type { BranchRule, Allowed } from "./contracts/branch-rules.ts";

/** How many people each word lets in, the fewest first. */
const RANK: Readonly<Record<Allowed, number>> = {
  administrators: 1,
  developers: 3,
  maintainers: 2,
  nobody: 0,
};
type Rights = Pick<BranchRule, "allow_force_push" | "merge" | "push"> & {
  /** Whether anybody may push, those a rule names besides its roles among them. */
  readonly isPushed: boolean;
};

export const isMore = (one: Allowed, than: Allowed) => RANK[one] > RANK[than];
const most = (one: Allowed, other: Allowed) =>
  isMore(one, other) ? one : other;

/** What a rule lets happen: whoever may push may merge too. */
const effective = ({
  allow_force_push,
  lets_in_others,
  merge,
  push,
}: BranchRule): Rights => ({
  allow_force_push,
  isPushed: push !== "nobody" || lets_in_others,
  merge: most(merge, push),
  push,
});
/** What several rules let happen together. */
const together = (one: Rights, other: Rights): Rights => ({
  allow_force_push: one.allow_force_push || other.allow_force_push,
  isPushed: one.isPushed || other.isPushed,
  merge: most(one.merge, other.merge),
  push: most(one.push, other.push),
});
/**
 * Whether somebody may force push: GitLab asks whether any rule of the branch allows it, and whether any
 * lets them push, which can be two rules.
 */
const isForced = ({ allow_force_push, isPushed }: Rights) =>
  allow_force_push && isPushed;
/** Whether the first lets anybody push or merge whom the second does not. */
const letsInMore = (one: Rights, than: Rights) =>
  isMore(one.push, than.push) || isMore(one.merge, than.merge);
/** Whether the first lets anything happen that the second does not. */
const allowsMore = (one: Rights, than: Rights) =>
  letsInMore(one, than) || (isForced(one) && !isForced(than));

const STAR = "*";
/**
 * Whether a branch can match both patterns, where `*` stands for any characters. With `isName` the second
 * is taken as it is written, which its own `*` then matches only where the first has one: it says whether
 * the first pattern matches all the second does.
 */
const meets = (one: string, other: string, isName: boolean) => {
  // Whether what is left of `one` can match what is left of `other`, from their ends to their starts.
  let below: boolean[] = [];
  for (let i = one.length; i >= 0; i -= 1) {
    const row: boolean[] = [];
    for (let j = other.length; j >= 0; j -= 1) {
      const isEnd = i === one.length && j === other.length;
      const next = row[j + 1] ?? false;
      if (one[i] === STAR) {
        row[j] = (below[j] ?? false) || next;
      } else if (!isName && other[j] === STAR) {
        row[j] = next || (i < one.length && (below[j] ?? false));
      } else {
        row[j] =
          isEnd ||
          (i < one.length && one[i] === other[j] && (below[j + 1] ?? false));
      }
    }
    below = row;
  }
  return below[0] ?? false;
};
/** Whether some branch can match both. */
export const overlaps = (one: string, other: string) =>
  meets(one, other, false);
/** Whether every branch that matches the second matches the first. */
export const covers = (one: string, other: string) => meets(one, other, true);

/** What the rules that match all of a pattern let happen there; undefined when there is none. */
export const allowedBy = (
  rules: readonly BranchRule[],
  pattern: string
): Rights | undefined => {
  let all: Rights | undefined;
  for (const rule of rules) {
    if (covers(rule.name, pattern)) {
      all =
        all === undefined ? effective(rule) : together(all, effective(rule));
    }
  }
  return all;
};

/** Whether somebody may force push where all these rights hold. */
export const forces = isForced;

/** The rules whose branches `rule` opens further than they are with all of `others`, and `was` before it. */
export const loosened = (
  rule: BranchRule,
  others: readonly BranchRule[],
  was?: BranchRule
) =>
  others.filter((one) => {
    const rest = allowedBy(others, one.name) ?? effective(one);
    return allowsMore(
      together(rest, effective(rule)),
      was === undefined ? rest : together(rest, effective(was))
    );
  });
/** The rules that let somebody push or merge on some of the branches of `rule` whom it does not. */
export const looser = (rule: BranchRule, others: readonly BranchRule[]) =>
  others.filter(
    (one) => one.lets_in_others || letsInMore(effective(one), effective(rule))
  );
/**
 * The rules that keep force pushes going on branches of `rule` where it does not bring them itself. Who may
 * push there can come from it, from that rule or from a third one that meets it.
 */
export const stillForced = (rule: BranchRule, others: readonly BranchRule[]) =>
  isForced(effective(rule))
    ? []
    : others.filter(
        (one) =>
          one.allow_force_push &&
          [rule, ...others].some(
            (each) => effective(each).isPushed && overlaps(each.name, one.name)
          )
      );
