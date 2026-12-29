// What a person left out is kept on one account of an app, and holds for the suites kept apart from
// it too (apart.ts). When that account goes, their other accounts keep it: a sign-in still open
// would turn the service on otherwise.
import { randomUUID } from "node:crypto";

import { Effect } from "effect";

import {
  accountsOfApp,
  onAmong,
  onOf,
  sameAccount,
  samePerson,
  services,
  updateAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { isForAgents } from "./apart.ts";
import { isOwnId } from "./own-services.ts";
import { rechosen } from "./service-choice.ts";

/**
 * An account with what another one of the person's left out: each with the mark it had there, so it
 * is no newer than it was. Where both left it out nobody can say which was later: it counts as now.
 */
const withChoiceOf = (
  current: AccountRecord,
  marks: ReadonlyMap<string, string>
): AccountRecord => {
  const { left_out: own = [] } = current;
  const { left_out_marks: kept = {}, ...rest } = rechosen(current, {
    asked: [],
    leftOut: [...own, ...marks.keys()],
    on: Object.keys(onOf(current)),
  });
  const merged = { ...kept };
  for (const id of rest.left_out ?? []) {
    const theirs = marks.get(id);
    if (theirs !== undefined && theirs !== kept[id]) {
      merged[id] = own.includes(id) ? randomUUID() : theirs;
    }
  }
  return { ...rest, left_out_marks: merged };
};

/** Before an account is removed: keeps what it left out on the person's others in the same app. */
export const keepChoice = Effect.fnUntraced(function* keepChoice(
  record: AccountRecord
) {
  // One from before marks says nothing of when: it is not made newer than it was.
  // The sign-in for agents goes with this account: what was said of it is no choice for another.
  const marked = Object.entries(record.left_out_marks ?? {}).filter(
    ([id]) => !isOwnId(id)
  );
  if (marked.length === 0) {
    return;
  }
  const beside = (yield* accountsOfApp(record.service)).filter(
    (other) =>
      other.service !== record.service &&
      !isForAgents(other.service) &&
      samePerson(other, record)
  );
  const on = onAmong(beside, yield* services.list);
  const marks = new Map(marked.filter(([id]) => !on.includes(id)));
  if (marks.size === 0) {
    return;
  }
  for (const other of beside) {
    yield* updateAccount(other, (current) =>
      sameAccount(current, other) ? withChoiceOf(current, marks) : current
    );
  }
});
