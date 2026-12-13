// @vitest-environment happy-dom
import { BrowserHost, Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { createConfirm } from "../src/alert-dialog"
import { createOverlays, OverlayHost } from "../src/overlays"
import { createToaster } from "../src/toast"

const tick = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 50))
)

const hosting = <A>(
  test: (
    app: HTMLElement,
    registry: ReturnType<typeof createOverlays>
  ) => Effect.Effect<A>
) => {
  const registry = createOverlays()
  const App = Html.component({
    name: "App",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      h.div.children(
        OverlayHost(h, {
          props: { overlays: registry, toast: { class: "toasts" } },
        })
      ),
  })
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const app = yield* Effect.acquireRelease(
          Effect.sync(() =>
            document.body.appendChild(document.createElement("div"))
          ),
          (element) => Effect.sync(() => element.remove())
        )
        yield* BrowserHost.mountEffect(App as never, {}, app)
        yield* tick
        return yield* test(app, registry)
      })
    ) as Effect.Effect<A>
  )
}

it("renders a toaster's region from its toasts' data", () =>
  hosting((app, overlays) =>
    Effect.gen(function* () {
      const toaster = createToaster({ overlays })
      let acted = 0
      toaster("Saved", {
        description: "Your changes are live",
        duration: Infinity,
        action: { label: "Undo", onAction: () => void acted++ },
      })
      yield* tick
      const region = app.querySelector("section.toasts")!
      expect(region).not.toBeNull()
      expect(region.textContent).toContain("Saved")
      expect(region.textContent).toContain("Your changes are live")
      const undo = [...region.querySelectorAll("button")].find(
        (button) => button.textContent === "Undo"
      )!
      undo.click()
      yield* tick
      expect(acted).toBe(1)
    })
  ))

it("asks confirm()'s question and answers with the button pressed", () =>
  hosting((app, overlays) =>
    Effect.gen(function* () {
      const confirm = createConfirm({ overlays })
      const answer = confirm({
        title: "Delete project?",
        confirmLabel: "Delete",
      })
      yield* tick
      yield* tick
      const question = app.querySelector('[role="alertdialog"]')!
      expect(question).not.toBeNull()
      expect(question.textContent).toContain("Delete project?")
      const yes = [...question.querySelectorAll("button")].find(
        (button) => button.textContent === "Delete"
      )!
      yes.click()
      expect(yield* Effect.promise(() => answer)).toBe(true)
      yield* tick
      yield* tick
      expect(app.querySelector('[role="alertdialog"]')).toBeNull()
    })
  ))

it("an overlay host unmounted before its confirm opens answers it with no, and asks the next", async () => {
  const overlays = createOverlays()
  const App = Html.component({
    name: "App",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => h.div.children(OverlayHost(h, { props: { overlays } })),
  })
  const confirm = createConfirm({ overlays })
  let answer: boolean | undefined
  // Mounts the host, runs `during`, then unmounts it.
  const host = <A>(during: Effect.Effect<A>) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const app = yield* Effect.acquireRelease(
            Effect.sync(() =>
              document.body.appendChild(document.createElement("div"))
            ),
            (element) => Effect.sync(() => element.remove())
          )
          yield* BrowserHost.mountEffect(App as never, {}, app)
          yield* tick
          return yield* during
        })
      ) as Effect.Effect<A>
    )
  await host(
    Effect.promise(() => {
      void confirm({ title: "Delete the file?" }).then(
        (value) => (answer = value)
      )
      return Promise.resolve()
    })
  )
  await Effect.runPromise(tick)
  expect(answer).toBe(false)
  await host(
    Effect.gen(function* () {
      void confirm({ title: "Discard the draft?" })
      yield* tick
      yield* tick
      expect(
        document.querySelector('[role="alertdialog"]')?.textContent
      ).toContain("Discard the draft?")
    })
  )
})
