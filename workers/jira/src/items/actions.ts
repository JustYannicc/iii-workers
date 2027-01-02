import type { Schema } from "effect";
// The one table of what a page can press, each with the worker's function for it. Whatever others see
// needs the person's approval of exactly that call, which a page cannot ask for yet: it is shown, and
// says so. Which of them ask is read from the contracts, not kept here a second time.
import type { FunctionSpec } from "iii-effect/contract";
import { asClick, SHOWN_STATE } from "item-pages";
import type { ClicksChange } from "item-pages/click";
import type { Action, Need } from "item-pages/format";

import {
  createComment,
  deleteComment,
  transitionIssue,
  updateComment,
  updateIssue,
  watchIssue,
} from "../contracts.ts";
import { changeItem, DOES, SMALL } from "../contracts/items-click.ts";
import type { Do } from "../contracts/items-click.ts";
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

/** What has no way back, or may have none, such as a move: a page asks once more. */
const ASKS_ONCE_MORE: ReadonlySet<Do> = new Set<Do>(["delete_comment", "move"]);

/** Which change a click on it is, by the function that asks and what the page calls it. */
const CLICKS = new Map(
  DOES.map(
    (name) => [`${FUNCTIONS[name].id} ${CALLED[name] ?? name}`, name] as const
  )
);

/**
 * The same action once the person lets their clicks change things: what needed an approval is a click, with
 * `small` only what is one of the small changes. Any other stays as it is, with why. `status` is the one the
 * issue is shown in.
 */
export const throughClick =
  (status: string | undefined, may: ClicksChange) =>
  (action: Action): Action => {
    const does = CLICKS.get(`${action.function_id} ${action.action}`);
    return does === undefined ||
      may === "off" ||
      (may === "small" &&
        (status === undefined || !SMALL.some((one) => one === does)))
      ? action
      : asClick(action, {
          asks: ASKS_ONCE_MORE.has(does),
          do: does,
          functionId: changeItem.id,
          ...(status !== undefined && { shown: { [SHOWN_STATE]: status } }),
        });
  };
