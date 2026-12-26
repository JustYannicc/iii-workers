// What the workflows run of this repository where a token can write to it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { test } from "vitest";
import { parse } from "yaml";

const FOLDER = ".github/workflows";
/** Named one by one: a workflow that says `write-all` instead does not decode. */
const Permissions = Schema.Record(Schema.String, Schema.String);
const Values = Schema.Record(Schema.String, Schema.Unknown);
/** Where a workflow or a job says how all its steps run. */
const Around = {
  container: Schema.optional(Schema.Unknown),
  defaults: Schema.optional(Schema.Unknown),
  env: Schema.optional(Schema.Unknown),
  services: Schema.optional(Schema.Unknown),
};
const Workflow = Schema.Struct({
  ...Around,
  jobs: Schema.Record(
    Schema.String,
    Schema.Struct({
      ...Around,
      permissions: Schema.optional(Permissions),
      steps: Schema.optional(
        Schema.Array(
          Schema.Struct({
            env: Schema.optional(Values),
            run: Schema.optional(Schema.String),
            shell: Schema.optional(Schema.String),
            uses: Schema.optional(Schema.String),
          })
        )
      ),
    })
  ),
  permissions: Schema.optional(Permissions),
});
const decode = Schema.decodeUnknownSync(Workflow);

/** The jobs whose token can write anything, by workflow and name, with their steps. */
const writers = readdirSync(FOLDER).flatMap((file) => {
  const workflow = decode(
    parse(readFileSync(path.join(FOLDER, file), "utf-8"))
  );
  return Object.entries(workflow.jobs).flatMap(([name, job]) => {
    const token = job.permissions ?? workflow.permissions;
    assert.ok(token !== undefined, `${file} says what ${name} may do`);
    return Object.values(token).includes("write")
      ? [{ around: [workflow, job], job: `${file} ${name}`, steps: job.steps }]
      : [];
  });
});

/** A step's commands, one a line, those split over lines put together. */
const commandsOf = (run: string) =>
  run
    .replaceAll(/\\\n\s*/gu, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** From main's files to the README the script wrote of them. */
const CONTAINED = [
  'tree="$(mktemp -d)"',
  'git archive HEAD | tar -x -C "$tree"',
  'docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges --user "$(id -u):$(id -g)" --volume "$tree:/repo" --volume "$PWD/node_modules:/repo/node_modules:ro" --workdir /repo "$NODE_IMAGE" node scripts/readme.ts > /dev/null 2>&1',
  'test -f "$tree/README.md"',
  'test ! -L "$tree/README.md"',
  'cp --remove-destination --no-target-directory "$tree/README.md" README.md',
];
const COMMIT = [
  "if ! git diff --quiet README.md; then",
  'git config user.name "github-actions[bot]"',
  'git config user.email "41898282+github-actions[bot]@users.noreply.github.com"',
  'git commit -m "Regenerate the README\'s tables" README.md',
];
const INSTALL =
  "pnpm install --frozen-lockfile --ignore-scripts --reporter=default";

test("where a token can write, these commands run and no others", () => {
  assert.deepEqual(
    Object.fromEntries(
      writers.map(({ job, steps = [] }) => [
        job,
        steps.flatMap(({ run = "" }) => commandsOf(run)),
      ])
    ),
    {
      "land.yml finish": [
        'echo "at=$(date +%s)" >> "$GITHUB_OUTPUT"',
        INSTALL,
        "node scripts/lander.ts finish",
        "git fetch --quiet origin +refs/heads/main:refs/remotes/origin/main",
        "git switch --quiet --detach origin/main",
        ...CONTAINED,
        ...COMMIT,
        "git pull --quiet --rebase origin main",
        "git push --quiet origin HEAD:main",
        "fi",
      ],
      "land.yml pick": [INSTALL, "node scripts/lander.ts pick"],
      "readme.yml readme": [
        INSTALL,
        ...CONTAINED,
        ...COMMIT,
        "git pull --rebase origin main",
        "git push origin HEAD:main",
        "fi",
      ],
    }
  );
});

test("where a token can write, nothing else decides how a command runs", () => {
  for (const { around, job, steps = [] } of writers) {
    for (const { container, defaults, env, services } of around) {
      assert.deepEqual(
        [container, defaults, env, services],
        [undefined, undefined, undefined, undefined],
        job
      );
    }
    for (const { env = {}, shell, uses = "" } of steps) {
      assert.equal(shell, undefined, job);
      assert.match(uses, /^(?:[\w-]+\/[\w-]+@[0-9a-f]{40})?$/u, job);
      for (const name of Object.keys(env)) {
        assert.match(
          name,
          /^(?:GH_TOKEN|LAND_[A-Z_]+|NODE_IMAGE|GIT_CONFIG_(?:COUNT|KEY_0|VALUE_0))$/u,
          job
        );
      }
    }
  }
});

test("the README's step runs no git hooks, and its container the Node the repository pins", () => {
  const steps = writers
    .flatMap((writer) => writer.steps ?? [])
    .filter(({ run = "" }) => run.includes("docker run"));
  assert.equal(steps.length, 2);
  const version = readFileSync(".node-version", "utf-8").trim();
  for (const { env = {} } of steps) {
    const { NODE_IMAGE, ...git } = env;
    assert.deepEqual(git, {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: "/dev/null",
    });
    const image = Schema.decodeUnknownSync(Schema.String)(NODE_IMAGE);
    const [name, digest = ""] = image.split("@");
    assert.equal(name, `docker.io/library/node:${version}-trixie-slim`);
    assert.match(digest, /^sha256:[0-9a-f]{64}$/u);
  }
});
