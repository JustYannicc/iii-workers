import assert from "node:assert/strict";
import { test } from "node:test";

import {
  converted,
  encodersOf,
  helperUses,
  helpersOf,
} from "./path-params-codemod.ts";

await test("an encoded value and a plain one move into params, named for their last name", () => {
  assert.equal(
    converted(
      `send({ method: "GET", path: \`\${ME}/items/\${encodeURIComponent(input.id)}/notes/\${note}\` })`
    ),
    `send({ method: "GET", params: { id: input.id, note }, path: \`\${ME}/items/{id}/notes/{note}\` })`
  );
});

await test("two values with the same last name get placeholders of their own", () => {
  assert.equal(
    converted(
      `path: \`/v1/forms/\${encodeURIComponent(form.id)}/responses/\${encodeURIComponent(response.id)}\``
    ),
    `params: { id: form.id, id_2: response.id }, path: \`/v1/forms/{id}/responses/{id_2}\``
  );
});

await test("constants stay, what it cannot name stays, and a converted template is left as it is", () => {
  const constant = `path: \`\${V3}/calendars\``;
  assert.equal(converted(constant), constant);
  const choice = `path: \`/a/\${id ?? "all"}\``;
  assert.equal(converted(choice), choice);
  const once = converted(`path: \`/a/\${id}\``);
  assert.equal(converted(once), once);
});

await test("a one-parameter path helper hands back its template and value, and its uses spread it or merge its params", () => {
  const { names, text } = helpersOf(
    `const crawl = (id: string) => \`/v2/crawl/\${encodeURIComponent(id)}\`;`
  );
  assert.deepEqual(names, ["crawl"]);
  assert.equal(
    text,
    "const crawl = (id: string) => ({ params: { crawl: id }, path: `/v2/crawl/{crawl}` });"
  );
  assert.equal(
    helperUses("send({ path: crawl(id) })", names),
    "send({ ...crawl(id) })"
  );
  assert.equal(
    helperUses(`send({ path: \`\${crawl(id)}/errors\` })`, names),
    `send({ params: crawl(id).params, path: \`\${crawl(id).path}/errors\` })`
  );
  assert.equal(
    helperUses(
      `send({ params: { page }, path: \`\${crawl(id)}/pages/{page}\` })`,
      names
    ),
    `send({ params: { ...crawl(id).params, page }, path: \`\${crawl(id).path}/pages/{page}\` })`
  );
  // A link or a sentence built from a value is no request path, and is left as it is.
  const link = helpersOf(
    `const editLink = (id: string) => \`https://docs.example.com/d/\${encodeURIComponent(id)}/edit\`;`
  );
  assert.deepEqual(link.names, []);
});

await test("a worker's own name for encodeURIComponent is an encoder too", () => {
  const encoders = encodersOf([
    "const at = encodeURIComponent;",
    "export const part = (value: string) => encodeURIComponent(value);",
  ]);
  assert.deepEqual(encoders.slice(-2), ["at", "part"]);
  assert.equal(
    converted(`path: \`/v1/chats/\${part(input.chat)}\``, encoders),
    `params: { chat: input.chat }, path: \`/v1/chats/{chat}\``
  );
});

await test("params a request already has stay beside the ones moved", () => {
  assert.equal(
    converted(
      `params: { verb }, path: \`/v1/albums/\${encodeURIComponent(input.album_id)}:{verb}\``
    ),
    `params: { verb, album_id: input.album_id }, path: \`/v1/albums/{album_id}:{verb}\``
  );
});
