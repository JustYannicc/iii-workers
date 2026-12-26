// A project's rules for branches, as GitLab lists them.
import type { Answer, Sent } from "connect/testing";

import { ok, project } from "./fixtures.ts";

/** What GitLab calls a level that is a role. */
const CALLED = new Map([
  [0, "No one"],
  [30, "Developers + Maintainers"],
  [40, "Maintainers"],
  [60, "Instance admins"],
]);
/** One of those a rule lets in. */
interface Access {
  readonly access_level: number;
  readonly access_level_description: string;
  readonly deploy_key_id: number | null;
  readonly group_id: number | null;
  readonly id?: number;
  readonly user_id: number | null;
}
export const role = (id: number, access_level: number): Access => ({
  access_level,
  access_level_description: CALLED.get(access_level) ?? "?",
  deploy_key_id: null,
  group_id: null,
  id,
  user_id: null,
});
/** A group the account may not see: only its words tell it from a role. */
export const HIDDEN = { ...role(9, 40), access_level_description: "Group" };

interface More {
  readonly allow_force_push?: boolean;
  readonly code_owner_approval_required?: boolean;
  readonly inherited?: boolean;
  readonly merge_access_levels?: readonly Access[];
  readonly push_access_levels?: readonly Access[];
  readonly unprotect_access_levels?: readonly Access[];
}
export const ruleOf = (
  name: string,
  push: number,
  merge: number,
  more: More = {}
) => ({
  allow_force_push: false,
  code_owner_approval_required: false,
  id: 100,
  inherited: false,
  merge_access_levels: [role(2, merge)],
  name,
  push_access_levels: [role(1, push)],
  unprotect_access_levels: [role(3, 40)],
  ...more,
});

/** A project whose default branch is main, with these rules. */
export const withRules =
  (...rules: readonly ReturnType<typeof ruleOf>[]) =>
  ({ path }: Sent): Answer => {
    if (path.endsWith("/protected_branches")) {
      return ok(rules);
    }
    return ok(
      path.endsWith("/repository/branches") ? [{ name: "main" }] : project
    );
  };
