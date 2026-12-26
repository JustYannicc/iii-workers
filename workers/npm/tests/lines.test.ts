// What the person reads before a release, a tag or a deprecation goes to npm: everything the call
// does, in the room the approval card has, or that the call will be refused.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { REFUSED } from "person-approval/line";
import { GateStandIn, unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  deprecatePackage,
  describeDeprecate,
  describePublish,
  describeRemoveTag,
  describeSetTag,
  describeStage,
  publishPackage,
  removeTag,
  setTag,
  stagePackage,
} from "../src/contracts.ts";
import * as functions from "../src/functions.ts";
import { service } from "../src/service.ts";

const gate = new GateStandIn();
const { run, sent } = withConnect(
  serve(...Object.values(functions), gate.consume),
  { body: { success: true }, status: 200 },
  { caller: { worker: "harness" }, service: service.service }
);

const lineOf =
  <I, O extends { readonly summary: string }, E>(
    contract: FunctionSpec<{ readonly arguments: I }, O, E>
  ) =>
  async (input: I) => {
    const read = await run(call(contract, { arguments: input }));
    assert.ok(read._tag === "Success", JSON.stringify(read));
    return read.success.summary;
  };

const release = {
  file: { bucket: "files", key: "tools.tgz" },
  integrity: `sha512-${"A".repeat(86)}==`,
  package: "@acme/tools",
  tag: "latest",
  version: "1.4.0",
};
const LONGEST = `@acme/${"a".repeat(208)}`;
const heldFile =
  "integrity: the file that goes out has to have it, and to be the package and version the line names";

test("the person publishing reads what goes out, to whom, and that it is for good", async () => {
  const line = lineOf(describePublish);
  assert.equal(
    await line({ ...release, access: "public", account: "work" }),
    'Publish @acme/tools 1.4.0 to npm from a file in storage under the tag "latest", making the whole package public, its older versions too. This version number can never be used again. As account "work"'
  );
  assert.equal(
    await line({ ...release, access: "restricted", package: "tools" }),
    `${REFUSED}only a package with a scope can be restricted`
  );
});

test("the person staging a release reads what is public at once", async () => {
  const line = lineOf(describeStage);
  assert.equal(
    await line({ ...release, access: "public", account: "work" }),
    'Stage @acme/tools 1.4.0 on npm from a file in storage for the tag "latest", making the whole package public, its older versions too. You release it on npmjs.com. If the name is new, it is public at once, with an empty version. As account "work"'
  );
  const long = await line({
    ...release,
    access: "restricted",
    account: "work-account",
    package: "@acme-internal/design-tokens",
    version: "10.20.30-beta.1",
  });
  assert.match(long, /A new name is public at once, with an empty version/u);
  assert.ok(long.length <= 256);
});

test("every field a release takes is in its line", async () => {
  const samples = [
    { account: "work" },
    { access: "public" as const },
    { access: "restricted" as const },
    { package: "@acme/other" },
    { tag: "next" },
    { version: "1.5.0" },
  ];
  const crowd = {
    package: "@acme-internal/design-tokens",
    version: "10.20.30-beta.1",
  };
  const held = { file: heldFile, integrity: heldFile };
  assert.deepEqual(
    [
      ...(await unshownFields({
        contract: publishPackage,
        crowd,
        held,
        lineOf: lineOf(describePublish),
        plain: release,
        samples,
      })),
      ...(await unshownFields({
        contract: stagePackage,
        crowd,
        held,
        lineOf: lineOf(describeStage),
        plain: release,
        samples,
      })),
    ],
    []
  );
});

test("every field a tag's change and a deprecation take is in its line", async () => {
  const { package: name, tag, version } = release;
  const names = [{ account: "work" }, { package: "@acme/other" }];
  const crowd = { package: `@acme/${"a".repeat(100)}` };
  assert.deepEqual(
    [
      ...(await unshownFields({
        contract: setTag,
        crowd,
        held: {},
        lineOf: lineOf(describeSetTag),
        plain: { package: name, tag, version },
        samples: [...names, { tag: "next" }, { version: "1.5.0" }],
      })),
      ...(await unshownFields({
        contract: removeTag,
        crowd,
        held: {},
        lineOf: lineOf(describeRemoveTag),
        plain: { package: name, tag: "next" },
        samples: [...names, { tag: "beta" }],
      })),
      ...(await unshownFields({
        contract: deprecatePackage,
        crowd: { message: "Use the next one. ".repeat(40) },
        held: {},
        lineOf: lineOf(describeDeprecate),
        plain: { message: "Use 2.0.0 instead", package: name, version },
        samples: [
          ...names,
          { message: "" },
          { message: "Broken" },
          { version: "1.5.0" },
        ],
      })),
    ],
    []
  );
});

test("a deprecation's message cannot pass for the line's own words, and says its length when cut", async () => {
  const line = lineOf(describeDeprecate);
  const { package: name, version } = release;
  const input = { package: name, version };
  assert.equal(
    await line({ ...input, message: 'Use 2.0.0". As account "x\u202E' }),
    String.raw`Deprecate @acme/tools 1.4.0 on npm. Whoever installs it reads "Use 2.0.0\". As account \"x\u202e". As default account`
  );
  const long = await line({
    ...input,
    account: "work",
    message: "word ".repeat(200),
  });
  assert.ok(long.length <= 256);
  assert.match(long, /…" \(1,000 characters\)\. As account "work"$/u);
});

test("a call whose names have no room in the line is refused before anything is asked or sent", async () => {
  const input = {
    account: "work",
    package: LONGEST,
    tag: "t".repeat(60),
  };
  assert.equal(
    await lineOf(describeRemoveTag)(input),
    `${REFUSED}the names are too long for one line: remove it yourself with npm dist-tag rm`
  );
  const result = await run(
    call(removeTag, input, { metadata: { __harness_session: "s_1" } })
  );
  assert.ok(result._tag === "Failure");
  assert.notEqual(result.failure._tag, "NeedsPersonApproval");
  assert.deepEqual(sent, []);
});
