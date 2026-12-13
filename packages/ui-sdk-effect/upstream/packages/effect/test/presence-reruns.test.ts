import { definePrimitive } from "@ui-sdk/core"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { createParts } from "../src/create-parts"
import { mounted, tick } from "./helpers"

const panel = definePrimitive({
  name: "presence-panel",
  state: (_options: {}) => ({ open: false, title: "" }),
  api: ({ store }) => ({
    setOpen: (open: boolean) => store.set({ open }),
    rename: (title: string) => store.set({ title }),
  }),
  slots: (slot) => ({
    content: slot<{ keep?: boolean }, { title: string }>({
      props: { keep: "boolean" },
      state: (state) => ({ title: state.title }),
      present: (state, { props }) => state.open || !!props.keep,
    }),
  }),
})

const Panel = createParts(panel, { content: "div" })

type Instance = ReturnType<typeof panel>

// A page whose view reads the panel's presence with `ask`.
const page = (
  ask: (
    parts: Parameters<NonNullable<Parameters<typeof Panel>[1]["view"]>>[0],
    keep: boolean
  ) => string,
  onView: (instance: Instance) => void
) =>
  Html.component({
    name: "Page",
    model: Schema.Boolean,
    message: Schema.TaggedUnion({ Kept: { keep: Schema.Boolean } }),
  }).make({
    init: () => false,
    update: (_$, message) => message.keep,
    view: (h, keep) =>
      h.div(
        h.button
          .class("keep")
          .on("click", () => ({ _tag: "Kept" as const, keep: true }))
          .children("Keep"),
        h.button
          .class("release")
          .on("click", () => ({ _tag: "Kept" as const, keep: false }))
          .children("Release"),
        Panel(h, {
          view: (parts) => {
            onView(parts.instance)
            return h.div.class("shown").attr("data-shown", ask(parts, keep))
          },
        })
      ),
  })

const shown = (app: HTMLElement) =>
  app.querySelector(".shown")!.getAttribute("data-shown")

it("a part's presence is read again only when it changes", () => {
  let instance!: Instance
  let reads = 0
  const Page = page(
    (parts) => {
      reads++
      return String(parts.present("content"))
    },
    (own) => (instance = own)
  )
  return mounted(Page, (app) =>
    Effect.gen(function* () {
      expect(reads).toBe(1)

      instance.api.setOpen(true)
      yield* tick
      expect(shown(app)).toBe("true")
      for (const title of ["a", "b", "c"]) {
        instance.api.rename(title)
        yield* tick
      }
      expect(reads).toBe(2)

      instance.api.setOpen(false)
      yield* tick
      expect(shown(app)).toBe("false")
      expect(reads).toBe(3)
    })
  )
})

it("each reader of a part's presence hears it with its own props", () => {
  let instance!: Instance
  const Page = page(
    (parts) =>
      `${parts.present("content", {})} ${parts.present("content", { keep: true })}`,
    (own) => (instance = own)
  )
  return mounted(Page, (app) =>
    Effect.gen(function* () {
      expect(shown(app)).toBe("false true")
      instance.api.setOpen(true)
      yield* tick
      expect(shown(app)).toBe("true true")
    })
  )
})

it("a part's presence follows a prop its answer reads only some of the time", () => {
  let instance!: Instance
  const Page = page(
    (parts, keep) => String(parts.present("content", { keep })),
    (own) => (instance = own)
  )
  return mounted(Page, (app) =>
    Effect.gen(function* () {
      instance.api.setOpen(true)
      yield* tick
      app.querySelector<HTMLElement>(".keep")!.click()
      yield* tick
      instance.api.setOpen(false)
      yield* tick
      app.querySelector<HTMLElement>(".release")!.click()
      yield* tick
      expect(shown(app)).toBe("false")
    })
  )
})
