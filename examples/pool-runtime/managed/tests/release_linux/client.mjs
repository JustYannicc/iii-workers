import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const cfg = JSON.parse(readFileSync("/proof/input.json", "utf8"));
const socket = "/run/managed/worker.sock";
const dir = statSync("/run/managed");
const peer = statSync(socket);
assert.equal(process.getuid(), 10003);
assert.equal(process.getgid(), 10004);
assert.ok(
  process.getgroups().every((g) => g === process.getgid()),
  "unexpected supplementary group"
);
assert.equal(dir.uid, 10002);
assert.equal(dir.gid, 10004);
assert.equal(dir.mode & 0o777, 0o710);
assert.equal(peer.uid, 10002);
assert.equal(peer.gid, 10004);
assert.equal(peer.mode & 0o777, 0o660);
const mount = readFileSync("/proc/self/mountinfo", "utf8")
  .split("\n")
  .find((x) => x.split(" - ")[0]?.split(" ")[4] === "/run/managed");
assert.ok(
  mount && mount.split(" - ")[0].split(" ")[5].split(",").includes("ro"),
  "managed socket mount is writable"
);
const post = async (path, body, bearer) =>
  await new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const headers = {
      "content-type": "application/json",
      "content-length": String(data.length),
    };
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    const req = request(
      { socketPath: socket, path, method: "POST", headers, timeout: 10000 },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          try {
            resolve({
              status: res.statusCode,
              body: JSON.parse(Buffer.concat(chunks).toString()),
            });
          } catch {
            reject(new Error("bad reply"));
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(data);
  });
const scim = async (method, path, body) => {
  const response = await fetch(`http://127.0.0.1:39872${path}`, {
    method,
    headers: {
      authorization: `Bearer ${cfg.scim}`,
      "content-type": "application/scim+json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const value = await response.json();
  if (response.status < 200 || response.status >= 300)
    throw new Error("SCIM refused");
  return value;
};
const getOrCreate = async (resource, filter, body) => {
  const found = await scim(
    "GET",
    `/scim/v2/${resource}?filter=${encodeURIComponent(filter)}`
  );
  if (found.Resources?.length) return found.Resources[0];
  return await scim("POST", `/scim/v2/${resource}`, body);
};
const user = await getOrCreate("Users", 'externalId eq "proof-member"', {
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
  userName: "proof-member",
  externalId: "proof-member",
  active: true,
});
const team = await getOrCreate("Groups", 'externalId eq "pool-team-proof"', {
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
  externalId: "pool-team-proof",
  displayName: "proof-team",
});
const admins = await getOrCreate("Groups", 'externalId eq "pool-admins"', {
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
  externalId: "pool-admins",
  displayName: "proof-admins",
});
for (const group of [team, admins]) {
  const current = await scim("GET", `/scim/v2/Groups/${group.id}`);
  if (!current.members?.some((row) => row.value === user.id))
    await scim("PATCH", `/scim/v2/Groups/${group.id}`, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "add", path: "members", value: [{ value: user.id }] }],
    });
}
if (cfg.seeded) {
  assert.ok(cfg.directoryOnly);
  const members = [];
  for (const externalId of ["proof-second", "proof-third"]) {
    const member = await getOrCreate("Users", `externalId eq "${externalId}"`, {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: externalId,
      externalId,
      active: true,
    });
    members.push({ value: member.id });
  }
  await scim("PATCH", `/scim/v2/Groups/${team.id}`, {
    schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
    Operations: [{ op: "add", path: "members", value: members }],
  });
}
if (cfg.directoryOnly) {
  process.stdout.write("Directory ready");
  process.exit(0);
}
const started = await post("/access/v1/device/start", {});
assert.equal(started.status, 200);
await delay((started.body.interval + 0.1) * 1000);
const login = await post("/access/v1/device/poll", {
  deviceCode: started.body.deviceCode,
});
// A caller that expects this person to be refused reads the reason from the exit code.
if (login.status === 400 && login.body.error === "access_denied")
  process.exit(4);
assert.equal(login.status, 200);
const issued = await post(
  "/access/v1/keys/issue",
  { kind: "short", includeCredential: true },
  login.body.session
);
assert.equal(issued.status, 200);
assert.equal(typeof issued.body.key, "string");
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const adminStart = await post("/access/v1/admin/start", {
  redirectUri: "http://127.0.0.1:54321/callback",
  codeChallenge: challenge,
});
assert.equal(adminStart.status, 200);
const authorization = await fetch(adminStart.body.url, {
  signal: AbortSignal.timeout(10000),
});
assert.equal(authorization.status, 200);
const code = await authorization.json();
const admin = await post("/access/v1/admin/complete", {
  state: code.state,
  code: code.code,
  codeVerifier: verifier,
});
assert.equal(admin.status, 200);
const policy = await post("/pool/v1/models/policy", {}, admin.body.session);
assert.equal(policy.status, 200);
process.stdout.write(
  "MANAGED_ROUTE_PROOF_PASS identity administrator socket\n"
);
