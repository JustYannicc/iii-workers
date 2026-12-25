// A project and the groups around it, answered as GitLab's source has it: a project's /groups names
// every group invited to it, its shared_with_groups only those the account may see, and /members/all of
// a group everybody the group, those above it and those invited to them let in.
import type { Answer, Sent } from "connect/testing";

import { ok, project, user } from "./fixtures.ts";

export const P = "/api/v4/projects/team%2Fengine";
export const SELF = 7;
export const GRACE = 8;
export const grace = {
  id: GRACE,
  name: "Grace Hopper",
  username: "grace.hopper",
  web_url: "https://gitlab.example.com/grace.hopper",
};
/** What a row of GitLab's says of somebody in a project or a group. */
interface Row {
  readonly access_level: number;
  readonly expires_at: string | null;
  readonly member_role?: { readonly name: string };
  readonly membership_state: "active" | "awaiting";
}
/** Somebody in a project or a group, in a role by GitLab's number. */
export const listed = (access_level: number, more: Partial<Row> = {}) => ({
  ...grace,
  access_level,
  created_at: "2026-12-01T10:00:00.000Z",
  expires_at: null,
  membership_state: "active" as const,
  ...more,
});

export interface World {
  /** Her own row in the project; null for none. */
  readonly direct?: Row | null;
  /** What each group's /members/all says of her, by the group's id; absent for not there. */
  readonly groups?: Readonly<Record<number, Row | "forbidden">>;
  /** Groups invited to the project, by id, with the most each gives; hidden where the account may not see it. */
  readonly invited?: Readonly<Record<number, number | "hidden">>;
  /** The groups the account itself is not in, by id. */
  readonly outside?: readonly number[];
  /** What GitLab answers a change with. */
  readonly answers?: Answer;
  /** Her row among all of the project's after she was removed; null for none. */
  readonly after?: Answer;
  readonly people?: readonly (typeof grace)[];
  /** The GitLab's own version; null where it does not say. */
  readonly version?: string | null;
  readonly project?: {
    readonly namespace?: { readonly id: number; readonly kind: string };
    readonly visibility?: string;
  };
}

/** The group the project is in. */
export const TEAM = 3;
const missing: Answer = { body: { message: "404 Not found" }, status: 404 };
const forbidden: Answer = { body: { message: "403 Forbidden" }, status: 403 };
const orMissing = (row: Row | null | undefined) =>
  row === null || row === undefined ? missing : ok(row);

const inGroup = (world: World, group: number, person: number): Answer => {
  if (person === SELF) {
    return world.outside?.includes(group) === true
      ? missing
      : ok({ ...user, ...listed(40) });
  }
  const row = world.groups?.[group];
  return row === "forbidden" ? forbidden : orMissing(row);
};

const IN_GROUP =
  /^\/api\/v4\/groups\/(?<group>\d+)\/members\/all\/(?<person>\d+)$/u;

export const members =
  (world: World = {}) =>
  ({ method, path }: Sent): Answer => {
    if (method !== "GET") {
      return world.answers ?? { body: null, status: 204 };
    }
    const invited = Object.entries(world.invited ?? {});
    const there = IN_GROUP.exec(path)?.groups;
    if (there !== undefined) {
      return inGroup(world, Number(there.group), Number(there.person));
    }
    const answers = new Map<string, Answer>([
      ["/api/v4/user", ok(user)],
      [
        "/api/v4/version",
        world.version === null
          ? missing
          : ok({ version: world.version ?? "19.7.1-ee" }),
      ],
      ["/api/v4/users", ok(world.people ?? [grace])],
      [
        P,
        ok({
          ...project,
          namespace: { id: TEAM, kind: "group" },
          shared_with_groups: invited
            .filter(([, most]) => most !== "hidden")
            .map(([id, most]) => ({
              group_access_level: most,
              group_id: Number(id),
            })),
          ...world.project,
        }),
      ],
      [
        `${P}/groups`,
        ok([
          { full_path: "team", id: TEAM },
          ...invited.map(([id]) => ({ full_path: `g${id}`, id: Number(id) })),
        ]),
      ],
      [
        `${P}/members/${GRACE}`,
        orMissing(world.direct === undefined ? listed(30) : world.direct),
      ],
      [`${P}/members/all/${GRACE}`, world.after ?? missing],
    ]);
    return answers.get(path) ?? missing;
  };
