// The line of a commit: every file whole, the folder they share said once where room is short, and
// nothing left out but how the files begin, which it then says.
import assert from "node:assert/strict";

import { test } from "vitest";

import { describeCommitFiles } from "../src/contracts.ts";
import { lineOf } from "./change.ts";

/** A project of 80 characters and a branch of 50. */
const LONG = {
  branch: "feature/PLAT-1234-make-the-engine-start-much-faste",
  project:
    "a-company-in-europe/platform-and-tooling/team-engine/service/engine-start-worker",
};
const SHORT = { branch: "main", project: "team/engine" };
const REFUSED = /^This will be refused/u;

const update = (file_path: string) => ({
  action: "update" as const,
  content: "export const wide = true;",
  file_path,
});
const move = (previous_path: string, file_path: string) => ({
  action: "move" as const,
  file_path,
  previous_path,
});
const commitOf = async (
  actions: readonly (
    | ReturnType<typeof move>
    | ReturnType<typeof update>
    | { readonly action: "delete"; readonly file_path: string }
  )[],
  where: typeof LONG = SHORT
) =>
  await lineOf(describeCommitFiles, {
    ...where,
    actions,
    message: "Make the network wider",
  });

const networkOf = async (place: string) =>
  await commitOf(
    ["index", "subnets", "routes"].map((name) =>
      update(`cloud/eu-${place}/eu-central-1/network/${name}.ts`)
    )
  );

test("a commit to production never reads as one to staging", async () => {
  const [production, staging] = await Promise.all(
    ["production", "staging"].map(networkOf)
  );
  assert.match(
    production ?? "",
    / in cloud\/eu-production\/eu-central-1\/network: update index\.ts: ".+", subnets\.ts: ".+", routes\.ts: ".+"\. /u
  );
  assert.match(
    staging ?? "",
    / in cloud\/eu-staging\/eu-central-1\/network: update index\.ts: /u
  );
});

test("three files of one long folder fit, and the folder is whole", async () => {
  const folder = "infrastructure/production/eu-central-1/network";
  const line = await commitOf(
    ["main", "vars", "outputs"].map((name) => update(`${folder}/${name}.tf`))
  );
  assert.ok(line.includes(` in ${folder}: update main.tf: `), line);
  assert.match(line, /, vars\.tf: ".+", outputs\.tf: "/u);
});

test("files of two folders are said in two groups, and what goes into them is left out last", async () => {
  const line = await commitOf([
    update("cloud/eu-production/eu-central-1/network/index.ts"),
    update("cloud/eu-staging/eu-central-1/network/index.ts"),
    update("cloud/eu-staging/eu-central-1/network/routes.ts"),
  ]);
  assert.equal(
    line,
    'Commit "Make …" to team/engine@"main": in cloud/eu-production/eu-central-1/network: update index.ts; in cloud/eu-staging/eu-central-1/network: update index.ts, routes.ts. MAY MERGE/CANCEL, UNAPPROVE, DEPLOY, PAID CI, TEXT OF FILES NOT SHOWN. As the default'
  );
});

test("files at the top are said to be there beside those of a folder", async () => {
  const line = await commitOf([
    update("README.md"),
    update("src/engine/start/faster/index.ts"),
    update("src/engine/start/faster/run.ts"),
    update("package.json"),
    { action: "delete", file_path: "src/engine/start/faster/old.ts" },
  ]);
  assert.match(line, /: at the top: update README\.md: /u);
  assert.match(line, /; in src\/engine\/start\/faster: update index\.ts: /u);
  assert.match(line, /, delete old\.ts\. /u);
});

test("a file moved from one folder into another names both", async () => {
  const line = await commitOf([
    move("services/engine/start/index.ts", "services/engine/begin/index.ts"),
    update("services/engine/begin/run.ts"),
    update("services/engine/begin/a-second-one.ts"),
  ]);
  assert.match(
    line,
    / in services\/engine: move start\/index\.ts to begin\/index\.ts, update begin\/run\.ts: /u
  );
});

test("with long names a commit of one short path fits, and one of 60 characters is refused", async () => {
  const [short, long] = await Promise.all([
    commitOf([update("src/engine/run-start.ts")], LONG),
    commitOf(
      [update("workers/engine/src/contracts/of-the/platform/run-start-now.ts")],
      LONG
    ),
  ]);
  assert.match(short, /: update src\/engine\/run-start\.ts: "/u);
  assert.match(long, REFUSED);
});

test("a commit with room names every file by its whole path", async () => {
  assert.equal(
    await commitOf([
      update("src/engine/a.ts"),
      { action: "delete", file_path: "src/engine/b.ts" },
    ]),
    'Commit "Make the network wider" to "main" of team/engine in src/engine: update a.ts as "export const wide = true;", delete b.ts. May merge, cancel a set merge, undo approvals, deploy, use paid CI. As the default'
  );
  assert.match(
    await commitOf([{ action: "delete", file_path: "src/engine/b.ts" }]),
    / to "main" of GitLab team\/engine: delete "src\/engine\/b\.ts"\. /u
  );
});

test("a name that could be read as more than one file keeps its quotes", async () => {
  const line = await commitOf([
    update("cloud/eu-production/eu-central-1/network/a.ts, delete b.ts"),
    update("cloud/eu-production/eu-central-1/network/c.ts"),
    update("cloud/eu-production/eu-central-1/network/d.ts"),
  ]);
  assert.ok(line.includes(' update "a.ts, delete b.ts"'), line);
});

test("no two files of a commit are said as one, however they are grouped", async () => {
  const files = [
    "a/x/one/service/src/index.ts",
    "a/y/one/service/src/index.ts",
    "a/index.ts",
    "index.ts",
  ];
  const line = await commitOf(files.map(update));
  assert.doesNotMatch(line, REFUSED);
  assert.doesNotMatch(line, /…\//u);
  for (const end of ["x/one/service/src", "y/one/service/src"]) {
    assert.ok(line.includes(end), line);
  }
});
