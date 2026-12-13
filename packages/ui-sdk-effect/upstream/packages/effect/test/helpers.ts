import type { Component } from "effect/ui"
import { BrowserHost, HtmlServer } from "effect/ui/html"
import { Effect } from "effect"

// Lets Effect UI's scheduler and core's queued work settle.
const tick = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 30))
)

const container = Effect.acquireRelease(
  Effect.sync(() => document.body.appendChild(document.createElement("div"))),
  (element) => Effect.sync(() => element.remove())
)

// Mounts `component` in a fresh container, settles, then runs `test`. The
// container and the app go away when the test ends.
const mounted = <A>(
  component: Component.Any,
  test: (app: HTMLElement) => Effect.Effect<A>
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const app = yield* container
        yield* BrowserHost.mountEffect(component as never, {}, app)
        yield* tick
        return yield* test(app)
      })
    )
  )

// The HTML a server renders for `component`.
const renderToString = (component: Component.Any) =>
  Effect.runPromise(
    HtmlServer.renderToHtml(component as never, {}, { budget: 0 })
  ).then((rendered) => rendered.html)

export { mounted, renderToString, tick }
