import type { Schema } from "effect";
// The one table of what a page can press, each with the worker's function for it. Whatever others see
// needs the person's approval of exactly that call, which a page cannot ask for yet: it is shown, and
// says so. Which of them ask is read from the contracts, not kept here a second time.
import type { FunctionSpec } from "iii-effect/contract";
import type { Action, Need } from "item-pages/format";

import {
  createComment,
  deleteComment,
  transitionIssue,
  updateComment,
  updateIssue,
  watchIssue,
} from "../contracts.ts";
import { ON_A_REQUEST } from "../visibility.ts";

type Named = Pick<FunctionSpec<never, unknown, unknown>, "id" | "onBehalf">;

/** Of the service desk's worker, which this one does not call: a test holds it to that contract. */
const COMMENT_ON_REQUEST: Named = { id: ON_A_REQUEST, onBehalf: "sends" };

const FUNCTIONS = {
  assignees: updateIssue,
  comment: createComment,
  comment_on_request: COMMENT_ON_REQUEST,
  delete_comment: deleteComment,
  edit: updateIssue,
  edit_comment: updateComment,
  labels: updateIssue,
  move: transitionIssue,
  watch: watchIssue,
} as const satisfies Record<string, Named>;
type Name = keyof typeof FUNCTIONS;

/** What the page calls it, where it is not the name above. */
const CALLED: Partial<Record<Name, string>> = {
  comment_on_request: "comment",
  delete_comment: "delete",
  edit_comment: "edit",
};

export type Input = Readonly<Record<string, Schema.Json>>;
type Blocked = NonNullable<Action["blocked"]>;

const NEEDS_APPROVAL: Blocked = {
  name: "needs_approval",
  why: "This needs your approval, and the web console can't ask for it yet. Do it in Jira, or ask an agent in a chat.",
};

interface More {
  readonly also?: readonly string[];
  readonly asks?: boolean;
  /** Why it cannot be done here, whoever approves it. */
  readonly why?: string | undefined;
  readonly choices?: Action["choices"];
  readonly needs?: readonly Need[];
}

/** An action as the page gets it. */
export const act = (
  name: Name,
  input: Input,
  { also = [], asks = false, choices, needs, why }: More = {}
): Action => {
  const { id, onBehalf }: Named = FUNCTIONS[name];
  const approval = onBehalf === "sends" ? NEEDS_APPROVAL : undefined;
  const blocked = why === undefined ? approval : { why };
  return {
    action: CALLED[name] ?? name,
    asks,
    function_id: id,
    input,
    ...(also.length > 0 && { also }),
    ...(blocked !== undefined && { blocked }),
    ...(choices !== undefined && { choices }),
    ...(needs !== undefined && { needs }),
  };
};

export const need = (
  field: string,
  name: string,
  more: Partial<Omit<Need, "field" | "name">> = {}
): Need => ({ field, name, required: true, ...more });
