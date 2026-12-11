// The registry's async-result: a query's AsyncResult through shadcn's Skeleton, Alert and the
// render prop, read straight from an atom with useAtomValue.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { useAtomValue } from "iii-effect-ui/react";

import { AsyncResultView } from "@/components/async-result";

import { cleanup, render, settle } from "./dom.tsx";

class BlankName extends Schema.TaggedError<BlankName>()("BlankName", {
  given: Schema.String,
}) {}

await test("async-result draws a skeleton, then the value, keeps it while reading again, then the failure", async () => {
  const registry = AtomRegistry.make();
  const greeting = Atom.make<
    AsyncResult.AsyncResult<string, BlankName | Error>
  >(AsyncResult.initial(true));
  const Page = () => (
    <AsyncResultView result={useAtomValue(greeting)}>
      {(message, waiting) => <p data-waiting={waiting}>{message}</p>}
    </AsyncResultView>
  );
  const page = await render(<Page />, registry);
  assert.ok(document.querySelector('[data-slot="skeleton"]'));

  await settle(() => {
    registry.set(greeting, AsyncResult.success("Hello, Ada"));
  });
  assert.equal(document.querySelector('[data-slot="skeleton"]'), null);
  assert.equal(page.querySelector("p")?.textContent, "Hello, Ada");

  await settle(() => {
    registry.set(
      greeting,
      AsyncResult.success("Hello, Ada", { waiting: true })
    );
  });
  assert.equal(page.querySelector("p")?.dataset.waiting, "true");

  await settle(() => {
    registry.set(greeting, AsyncResult.fail(new Error("the engine is away")));
  });
  const alert = page.querySelector('[role="alert"]');
  assert.match(alert?.textContent ?? "", /the engine is away/u);

  // A typed failure with no message of its own is named by its tag.
  await settle(() => {
    registry.set(greeting, AsyncResult.fail(new BlankName({ given: "" })));
  });
  assert.match(
    page.querySelector('[data-slot="alert-description"]')?.textContent ?? "",
    /BlankName/u
  );
  await cleanup();
});
