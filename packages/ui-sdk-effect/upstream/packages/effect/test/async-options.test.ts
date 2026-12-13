import { Subscription, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { expect, test } from "vitest"
import { createAsyncOptions } from "../src/async-options"
import { tick } from "./helpers"

const Status = Schema.Literals(["idle", "loading", "error"])
const Message = UiSchema.TaggedEnum({ Loaded: { status: Status } })

// The loader beside the component, which loads as its Subscription starts and
// cancels as it stops, as the docs set it up for an immediate load.
function recordLoads() {
  const signals: AbortSignal[] = []
  const options = createAsyncOptions<string>((_query, { signal }) => {
    signals.push(signal)
    return new Promise<string[]>(() => {})
  })
  const loads = Subscription.make(
    "options",
    Stream.callback<typeof Message.Type>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const unsubscribe = options.subscribe(() =>
            Queue.offerUnsafe(
              queue,
              Message.Loaded({ status: options.getState().status })
            )
          )
          options.reload()
          return unsubscribe
        }),
        (unsubscribe) =>
          Effect.sync(() => {
            unsubscribe()
            options.cancel()
          })
      )
    )
  )
  const Options = Html.component({
    name: "Options",
    model: Status,
    message: Message,
  }).make({
    init: () => "loading" as const,
    update: ($, message) =>
      Message.match(message, { Loaded: ({ status }) => $.set(status) }),
    subscriptions: () => [loads],
    view: (h, status) => h.p(status),
  })
  return { signals, Options }
}

test("an immediate load starts once the component mounts, and cancels on unmount", async () => {
  const { signals, Options } = recordLoads()
  const root = document.body.appendChild(document.createElement("div"))
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* BrowserHost.mountEffect(Options, {}, root)
        yield* tick
        expect(root.textContent).toBe("loading")
        expect(signals).toHaveLength(1)
      })
    )
  )
  expect(signals.map((signal) => signal.aborted)).toEqual([true])
  root.remove()
})
