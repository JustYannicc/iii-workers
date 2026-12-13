import assert from "node:assert/strict";
import { test } from "node:test";

import { PARAMS_PATHS, requestPathProblems } from "./request-paths.ts";

const file = (text: string, path = "src/requests.ts") => ({ path, text });
const constants = file(
  'export const ME = "/gmail/v1/users/me";\nexport const PUBLIC = "https://calendar.example.com/calendar";',
  "src/google.ts"
);
/** The problems of `text` in a worker that also defines ME and PUBLIC. */
const judged = (text: string) => requestPathProblems([constants, file(text)]);

await test("a value encoded into a path after a path constant fails, and the message names the fix", () => {
  const [problem, ...rest] = judged(
    `const read = (id: string) => ({ path: \`\${ME}/messages/\${encodeURIComponent(id)}\` });`
  );
  assert.deepEqual(rest, []);
  assert.match(
    problem ?? "",
    /^src\/requests\.ts:1: a request path built from a value/u
  );
  assert.match(problem ?? "", /params: \{ id \}/u);
});

await test("a value put in a path as it is, by a template or by +, fails", () => {
  assert.equal(
    judged(`const p = (id: string) => \`/1/members/\${id}\`;`).length,
    1
  );
  assert.equal(
    judged('const p = (id: string) => "/1/members/" + id;').length,
    1
  );
  assert.equal(
    judged('const p = (id: string) => ME + "/labels/" + id;').length,
    1
  );
});

await test("an encoder by another name, or a helper that encodes, is still an encoder", () => {
  assert.equal(
    judged(
      `const enc = encodeURIComponent;\nconst API = '/api/v4';\nexport const projectOf = (p: string) => \`\${API}/projects/\${enc(p)}\`;`
    ).length,
    1
  );
  // A helper that encodes, put into a path that starts with a value of its own.
  assert.equal(
    judged(
      `const pathOf = (a: string) => encodeURIComponent(a);\nconst at = (base: string, a: string) => \`\${base}/x/\${pathOf(a)}\`;`
    ).length,
    1
  );
});

await test("a template with params, constants and a choice between literals passes", () => {
  assert.deepEqual(
    judged(
      [
        `const a = (id: string) => ({ params: { id }, path: \`\${ME}/messages/{id}\` });`,
        `const b = (id?: string) => ({ params: { id }, path: \`\${ME}/drafts\${id === undefined ? '' : '/{id}'}\` });`,
        `const c = { path: \`\${ME}/labels\` };`,
      ].join("\n")
    ),
    []
  );
});

await test("a template made elsewhere passes: a member .path, or a name ending in Path", () => {
  assert.deepEqual(
    judged(
      [
        `const up = (input: { path: string }) => \`/upload\${input.path}\`;`,
        `const imp = (id: string) => \`\${eventsPath(id)}/import\`;`,
        `const at = (fooPath: string) => \`\${fooPath}/move\`;`,
      ].join("\n")
    ),
    []
  );
});

await test("a link for a person, an id or a header is no request path", () => {
  assert.deepEqual(
    judged(
      [
        `const link = (id: string) => \`https://docs.example.com/d/\${encodeURIComponent(id)}/edit\`;`,
        `const embed = (id: string) => \`\${PUBLIC}/embed?src=\${encodeURIComponent(id)}\`;`,
        `const eventId = (a: string, b: string) => \`\${a}/\${b}/cancelled\`;`,
        `const type = (s: string) => \`multipart/\${s}\`;`,
      ].join("\n")
    ),
    []
  );
});

await test("a value inside a choice, or a bare name such as path, is a value", () => {
  assert.equal(
    judged(
      `const p = (id?: string) => \`\${ME}/drafts\${id === undefined ? '' : \`/\${id}\`}\`;`
    ).length,
    2
  );
  assert.equal(
    judged(`const get = (path: string) => \`\${ME}/settings/\${path}\`;`)
      .length,
    1
  );
});

await test("a file that does not parse is a finding, never a pass", () => {
  assert.equal(requestPathProblems([file("const = ;")]).length, 1);
});

await test("the rule holds the workers that send their values through params", () => {
  assert.ok(PARAMS_PATHS.has("gmail"));
  assert.ok(PARAMS_PATHS.has("google-calendar"));
  for (const worker of ["gitlab", "google-sheets", "trello"]) {
    assert.ok(PARAMS_PATHS.has(worker), worker);
  }
});
