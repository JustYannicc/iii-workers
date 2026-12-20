import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Schema } from "effect";

import { isAccessDenied } from "../src/client.ts";
import type { AccessPath, boundAccessClient } from "../src/client.ts";
import type { issuer } from "../src/testing.ts";

interface Reply {
  status: number;
  value: Schema.JsonObject;
}

export const field = (value: Schema.JsonObject | undefined, key: string) => {
  assert.ok(Schema.is(Schema.Record(Schema.String, Schema.Json))(value));
  const result = value[key];
  assert.ok(Schema.is(Schema.String)(result));
  return result;
};

interface DirectoryTest {
  associate: (
    key: string
  ) => Promise<{ readonly _tag: string; readonly team?: string }>;
  client: ReturnType<typeof boundAccessClient>;
  idp: Awaited<ReturnType<typeof issuer>>;
  staff: string;
  provision: (
    path: string,
    body: Schema.JsonObject,
    method?: string
  ) => Promise<Reply>;
  signIn: (subject: string) => Promise<Reply>;
  exchange: (
    route: AccessPath,
    body: Schema.JsonObject,
    session?: string
  ) => Promise<Reply>;
}

// One directory, one issuer subject and one client throughout the transfer.
export const provisioning = async ({
  associate,
  client,
  idp,
  staff,
  provision,
  signIn,
  exchange,
}: DirectoryTest) => {
  const subject = randomUUID();
  const core = "urn:ietf:params:scim:schemas:core:2.0:";
  const user = await provision("Users", {
    schemas: [`${core}User`],
    userName: "two",
    externalId: subject,
    active: true,
  });
  assert.equal(user.status, 201);
  const id = field(user.value, "id");
  const group = await provision("Groups", {
    schemas: [`${core}Group`],
    externalId: "support",
    displayName: "Help",
  });
  assert.equal(group.status, 201);
  const support = field(group.value, "id");
  const patch = async (resource: string, operation: Schema.JsonObject) => {
    const response = await provision(
      resource,
      {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations: [operation],
      },
      "PATCH"
    );
    assert.equal(response.status, 200);
  };
  const add = { op: "add", path: "members", value: [{ value: id }] };
  const remove = { op: "remove", path: `members[value eq "${id}"]` };
  const denied = async () => {
    const result = await signIn(subject);
    assert.equal(result.status, 400);
    assert.equal(result.value.error, "access_denied");
  };
  const access = async (team: string) => {
    const atStart = idp.requests();
    const login = await signIn(subject);
    assert.equal(login.status, 200);
    const session = field(login.value, "session");
    const before = idp.requests();
    assert.ok(before > atStart);
    const issued = await exchange(
      "/access/v1/keys/issue",
      { kind: "short" },
      session
    );
    assert.equal(issued.status, 200);
    const key = field(issued.value, "key");
    const signedIn = await client.verifySession(session);
    const principal = await client.verify(key);
    assert.ok(signedIn.caller === id && principal.caller === id);
    assert.equal(signedIn.team, team);
    assert.equal(principal.team, team);
    const verdict = await associate(key);
    assert.equal(verdict._tag, "Team");
    assert.equal(verdict.team, team);
    assert.equal(idp.requests(), before);
    return async () => {
      const count = idp.requests();
      assert.deepEqual(await associate(key), { _tag: "Denied" });
      await assert.rejects(client.verify(key), isAccessDenied);
      await assert.rejects(client.verifySession(session), isAccessDenied);
      assert.equal(idp.requests(), count);
    };
  };

  await denied();
  await patch(`Groups/${staff}`, add);
  const staffRevoked = await access("team");
  // A push can add the new group before removing the old one.
  await patch(`Groups/${support}`, add);
  await staffRevoked();
  await denied();
  await patch(`Groups/${staff}`, remove);
  await staffRevoked();
  const supportRevoked = await access("service");
  await patch(`Groups/${support}`, remove);
  await supportRevoked();
  await denied();
  await patch(`Groups/${support}`, add);
  await supportRevoked();
  const deactivated = await access("service");
  await patch(`Users/${id}`, { op: "replace", path: "active", value: false });
  await deactivated();
  await denied();
  await patch(`Users/${id}`, { op: "replace", path: "active", value: true });
  await deactivated();
  await access("service");
};
