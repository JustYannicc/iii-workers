// What connect keeps of an MCP server's account, both ways over a version: a record an earlier
// connect wrote is read here, and one written here is read by that connect, should it come back.
import assert from "node:assert/strict";

import { Exit, Option, Schema, Struct } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import {
  mcpAccountsAddLive,
  mcpAccountsRemoveLive,
  mcpAccountsSignOutLive,
} from "../src/mcp-accounts.ts";
import { mcpAccountsRenameLive } from "../src/mcp-rename.ts";
import { MCP_URL, mcpWorld, refusalOf } from "./mcp-world.ts";

const work = { label: "work", service: "cloudflare" };
const SLOT = { key: "cloudflare-work", scope: "connect.mcp-accounts" };
// What mcp-client gives a plain OAuth entry at this address.
const FINGERPRINT =
  "074a00aff2d0168494bd87f2e67b7ef6446b63e9979a044fb92aa57b23940e58";

// The schema connect read these records by while the page could allow agents to read an account,
// copied whole: that version is out of this repository, and still has to read what is written now
// where a deployment goes back to it.
const EarlierRecord = Schema.Struct({
  auth: Schema.optionalKey(
    Schema.Struct({
      client_metadata_url: Schema.optionalKey(Schema.String),
      scopes: Schema.optionalKey(Schema.Array(Schema.String)),
      type: Schema.Literal("oauth"),
    })
  ),
  fingerprint: Schema.String,
  pending_fingerprint: Schema.optionalKey(Schema.String),
  label: Schema.String,
  grant: Schema.optionalKey(
    Schema.Struct({
      binding: Schema.Struct({
        fingerprint: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
        generation: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u)),
        identity: Schema.NullOr(
          Schema.Struct({
            issuer: Schema.String,
            subject: Schema.String,
            account_id: Schema.String,
            zone_ids: Schema.Array(Schema.String),
          })
        ),
      }),
      granted_at: Schema.Finite,
    })
  ),
  revision: Schema.optionalKey(Schema.String),
  removing: Schema.optionalKey(
    Schema.Literals(["sign_out", "remove", "confirm"])
  ),
  server: Schema.String,
  service: Schema.String,
  title: Schema.optionalKey(Schema.String),
  url: Schema.String,
  written_at: Schema.String,
});

/** A record of that version with every field it could hold. */
const EARLIER: typeof EarlierRecord.Type = {
  auth: { type: "oauth" },
  fingerprint: FINGERPRINT,
  grant: {
    binding: {
      fingerprint: FINGERPRINT,
      generation: "a".repeat(32),
      identity: null,
    },
    granted_at: 1_766_000_000_000,
  },
  label: "work",
  pending_fingerprint: "b".repeat(64),
  removing: "remove",
  revision: "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11",
  server: SLOT.key,
  service: "cloudflare",
  title: "Office",
  url: MCP_URL,
  written_at: "2025-12-01T00:00:00.000Z",
};

/** A world with the account added, and what is stored of it, as the state worker holds it. */
const added = async () => {
  const world = mcpWorld();
  const exit = await world.run(mcpAccountsAddLive.handler(work));
  assert.ok(Exit.isSuccess(exit), String(exit));
  const stored = async () => {
    const read = await world.run(call(stateGet, SLOT));
    assert.ok(Exit.isSuccess(read), String(read));
    return read.value;
  };
  return { ...world, stored };
};

const rename = (title: string) =>
  mcpAccountsRenameLive.handler({ ...work, title });

test("a record with a grant is read without it, and the next write drops the grant and nothing else", async () => {
  const { mcp, run, stored } = await added();
  assert.equal(mcp.servers.get(SLOT.key)?.fingerprint, FINGERPRINT);
  assert.ok(
    Exit.isSuccess(await run(call(stateSet, { ...SLOT, value: EARLIER })))
  );
  const listed = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(listed), String(listed));
  assert.deepEqual(listed.value.services[0]?.accounts, [
    {
      agents: "nothing",
      by: "connect",
      label: "work",
      removal_incomplete: "remove",
      server: SLOT.key,
      state: "sign_in_again",
      title: "Office",
    },
  ]);
  // Reading changes nothing stored.
  assert.deepEqual(await stored(), EARLIER);
  const renamed = await run(rename("Home"));
  assert.ok(Exit.isSuccess(renamed), String(renamed));
  assert.deepEqual(await stored(), {
    ...Struct.omit(EARLIER, ["grant"]),
    title: "Home",
  });
});

test("the earlier connect reads every record written now, whole and without a grant", async () => {
  const { mcp, run, stored } = await added();
  const readsWhole = async (fields: Partial<typeof EarlierRecord.Type>) => {
    const now = await stored();
    const read = Schema.decodeUnknownOption(EarlierRecord)(now);
    assert.ok(Option.isSome(read), JSON.stringify(now));
    // Decoding leaves out what a schema does not name: the same again is nothing left out.
    assert.deepEqual(read.value, now);
    assert.partialDeepStrictEqual(read.value, fields);
    assert.equal(read.value.grant, undefined);
  };
  await readsWhole({ auth: { type: "oauth" }, fingerprint: FINGERPRINT });
  assert.ok(Exit.isSuccess(await run(rename("Home"))));
  await readsWhole({ title: "Home" });
  mcp.breaks.set("mcp-client::managed::remove", "UNAVAILABLE");
  assert.equal(
    refusalOf(await run(mcpAccountsRemoveLive.handler(work))).step,
    "remove"
  );
  await readsWhole({ removing: "remove", title: "Home" });
});

test("a sign-out mcp-client does not answer is said as not checked, and the account stays", async () => {
  const { mcp, run, stored } = await added();
  const before = await stored();
  mcp.breaks.set("mcp-client::login::sign-out", "down");
  assert.equal(
    refusalOf(await run(mcpAccountsSignOutLive.handler(work))).code,
    "cant_check"
  );
  assert.deepEqual(await stored(), before);
});
