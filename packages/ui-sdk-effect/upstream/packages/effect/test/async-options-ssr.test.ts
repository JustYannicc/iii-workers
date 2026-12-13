import { Subscription } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { expect, test, vi } from "vitest"
import { createAsyncOptions } from "../src/async-options"
import { renderToString } from "./helpers"

// Runs with no DOM: the server renders the first load as loading, without starting it.
test("an immediate load doesn't run on the server, which renders it as loading", async () => {
  const load = vi.fn(() => new Promise<string[]>(() => {}))
  const options = createAsyncOptions(load)
  // The load starts with the Subscription, which only runs in the browser.
  const loads = Subscription.make(
    "options",
    Stream.fromEffect(Effect.sync(() => options.reload())).pipe(Stream.drain)
  )
  const Options = Html.component({
    name: "Options",
    model: Schema.String,
    message: Schema.Never,
  }).make({
    init: () => "loading",
    update: ($) => $.model,
    subscriptions: () => [loads],
    view: (h, status) => h.p(status),
  })
  const html = await renderToString(Options)
  expect(load).not.toHaveBeenCalled()
  expect(html).toMatch(/<p[^>]*>loading<\/p>/)
})
