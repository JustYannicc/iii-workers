// Whether an edit changes anything: GitLab answers one that changes nothing like any other, and a person
// who pressed a button a second after somebody else should read that it was so already.
import type { User } from "./contracts.ts";
import { isSameText } from "./ending.ts";

/** What an edit is compared with. */
export interface Thing {
  readonly assignees: readonly User[];
  readonly confidential?: boolean;
  readonly description: string | null;
  readonly due_date?: string | null | undefined;
  readonly labels: readonly string[];
  readonly lock_version?: number | null | undefined;
  readonly milestone?: { readonly id: number } | null | undefined;
  readonly reviewers?: readonly User[] | undefined;
  readonly state: string;
  readonly target_branch?: string;
  readonly title: string;
}

/** The fields of GitLab's edit of either, each left out or undefined when it stays. */
export interface Edit {
  readonly add_labels?: string | undefined;
  readonly assignee_ids?: readonly number[] | undefined;
  readonly confidential?: boolean | undefined;
  readonly description?: string | undefined;
  readonly due_date?: string | undefined;
  readonly lock_version?: number | undefined;
  readonly milestone_id?: number | undefined;
  readonly remove_labels?: string | undefined;
  readonly reviewer_ids?: readonly number[] | undefined;
  readonly state_event?: "close" | "reopen" | undefined;
  readonly target_branch?: string | undefined;
  readonly title?: string | undefined;
}

const STATES = { close: "closed", reopen: "opened" } as const;

/** The same people, in whatever order. */
export const isList = (
  there: readonly User[] | undefined,
  ids: readonly number[]
) =>
  there !== undefined &&
  there.length === new Set(ids).size &&
  there.every(({ id }) => ids.includes(id));

/** A field that is not sent stays, and so does one that says what is there. */
const stays = <A>(value: A | undefined, isThere: (value: A) => boolean) =>
  value === undefined || isThere(value);

/** Every field it sends says what GitLab has already. */
export const isAsItWas = (there: Thing, to: Edit) => {
  const { labels } = there;
  return (
    stays(to.add_labels, (names) =>
      names.split(",").every((name) => labels.includes(name))
    ) &&
    stays(
      to.remove_labels,
      (names) => !names.split(",").some((name) => labels.includes(name))
    ) &&
    stays(to.assignee_ids, (ids) => isList(there.assignees, ids)) &&
    stays(to.reviewer_ids, (ids) => isList(there.reviewers, ids)) &&
    stays(to.confidential, (is) => there.confidential === is) &&
    stays(to.description, (text) => isSameText(there.description, text)) &&
    stays(to.due_date, (day) => (there.due_date ?? "") === day) &&
    stays(to.milestone_id, (id) => (there.milestone?.id ?? 0) === id) &&
    stays(to.state_event, (event) => there.state === STATES[event]) &&
    stays(to.target_branch, (name) => there.target_branch === name) &&
    stays(to.title, (title) => there.title === title)
  );
};
