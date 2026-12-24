import assert from "node:assert/strict";

import { Schema } from "effect";

const core = "urn:ietf:params:scim:schemas:core:2.0:";
const patchOp = ["urn:ietf:params:scim:api:messages:2.0:PatchOp"];
export const TEAM_ROWS = [
  "t-up",
  "t-lease",
  "t-retry",
  "t-drain",
  "t-swap",
  "t-grant",
  "t-one",
  "t-two",
  "t-three",
  "t-four",
] as const;
export const ADMIN_GROUP = "pool-admins";
// Pushed without an external ID, so the policy knows them by their display name.
const UNIDENTIFIED: ReadonlySet<string> = new Set([
  "pool-team-t-swap",
  "pool-team-t-two",
]);
const nameOf = (group: string) => `Group ${group}`;
export const policyGroup = (group: string) =>
  UNIDENTIFIED.has(group) ? { displayName: nameOf(group) } : group;
const Json = Schema.Record(Schema.String, Schema.Json);
const decodeJson = Schema.decodeUnknownSync(Json);
const reply = async (response: Response) => {
  const value: unknown = await response.json();
  return { status: response.status, value: decodeJson(value) };
};

const text = (value: Schema.JsonObject, name: string) => {
  const item = value[name];
  assert.ok(Schema.is(Schema.String)(item), `SCIM reply has no ${name}`);
  return item;
};

export const directory = (scimPort: number, scim: string) => {
  const users = new Map<string, string>();
  const teamGroups = new Map<string, string>();
  let adminGroup: string | undefined;
  const provision = async (
    route: string,
    body: Schema.JsonObject,
    method = "POST"
  ) => {
    const response = await fetch(`http://127.0.0.1:${scimPort}${route}`, {
      method,
      signal: AbortSignal.timeout(5000),
      headers: {
        "content-type": "application/scim+json",
        authorization: `Bearer ${scim}`,
      },
      body: JSON.stringify(body),
    });
    return await reply(response);
  };

  const userId = async (subject: string) => {
    const known = users.get(subject);
    if (known !== undefined) {
      return known;
    }
    const created = await provision("/scim/v2/Users", {
      schemas: [`${core}User`],
      userName: `user-${users.size + 1}`,
      externalId: subject,
      active: true,
    });
    assert.equal(created.status, 201);
    const id = text(created.value, "id");
    users.set(subject, id);
    return id;
  };

  const groupId = async (externalId: string, teamsOnly = false) => {
    let known: string | undefined;
    if (teamsOnly) {
      known = teamGroups.get(externalId);
    } else if (externalId === ADMIN_GROUP) {
      known = adminGroup;
    }
    if (known !== undefined) {
      return known;
    }
    if (teamsOnly) {
      assert.ok(TEAM_ROWS.some((team) => `pool-team-${team}` === externalId));
    }
    const group = {
      schemas: [`${core}Group`],
      displayName: nameOf(externalId),
    };
    const created = await provision(
      "/scim/v2/Groups",
      UNIDENTIFIED.has(externalId) ? group : { ...group, externalId }
    );
    assert.equal(created.status, 201);
    const id = text(created.value, "id");
    if (teamsOnly) {
      teamGroups.set(externalId, id);
    } else if (externalId === ADMIN_GROUP) {
      adminGroup = id;
    }
    return id;
  };

  const patch = async (route: string, operation: Schema.JsonObject) => {
    const result = await provision(
      route,
      { schemas: patchOp, Operations: [operation] },
      "PATCH"
    );
    assert.equal(
      result.status,
      200,
      `SCIM update refused with ${result.status}`
    );
  };

  const move = async (subject: string, team: string) => {
    assert.ok(
      TEAM_ROWS.some((candidate) => candidate === team),
      "unknown team"
    );
    const id = await userId(subject);
    const target = await groupId(`pool-team-${team}`, true);
    await patch(`/scim/v2/Groups/${target}`, {
      op: "add",
      path: "members",
      value: [{ value: id }],
    });
    const others = [...teamGroups].flatMap(([external, group]) =>
      external === `pool-team-${team}` ? [] : [group]
    );
    await Promise.all(
      others.map(async (group) => {
        await patch(`/scim/v2/Groups/${group}`, {
          op: "remove",
          path: `members[value eq "${id}"]`,
        });
      })
    );
  };

  const ensureAdmin = async (subject: string, team: string) => {
    await move(subject, team);
    const id = await userId(subject);
    const group = await groupId(ADMIN_GROUP);
    await patch(`/scim/v2/Groups/${group}`, {
      op: "add",
      path: "members",
      value: [{ value: id }],
    });
  };

  return {
    move,
    ensureAdmin,
    remove: async (subject: string) => {
      await patch(`/scim/v2/Users/${await userId(subject)}`, {
        op: "replace",
        path: "active",
        value: false,
      });
    },
  };
};
