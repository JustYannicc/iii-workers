import { definePrimitive, selects } from "@ui-sdk/core"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { createParts } from "../src/create-parts"
import { mounted, tick } from "./helpers"

type Point = { x: number }

// A page that renders `Parts` with `view`, which hands back the instance.
const page = <M>(
  model: Schema.Codec<M, any>,
  init: M,
  view: (h: Html.H<any>, model: M) => unknown
) =>
  Html.component({
    name: "Page",
    model: model as Schema.Codec<M, unknown>,
    message: Schema.Struct({
      _tag: Schema.Literal("Set"),
      model: Schema.Unknown,
    }),
  }).make({
    init: () => init,
    update: (_$, message) => message.model as M,
    view: view as never,
  })

const plot = definePrimitive({
  name: "derived-objects",
  state: (_options: {}) => ({ x: 0, title: "" }),
  api: ({ store }) => ({
    move: (x: number) => store.set({ x }),
    rename: (title: string) => store.set({ title }),
  }),
  slots: (slot) => ({
    marker: slot<{}, { point: Point; points: Point[] }>({
      state: (state) => ({ point: { x: state.x }, points: [{ x: state.x }] }),
    }),
  }),
})

const Plot = createParts(plot, { marker: "div" })

it("state derived as new objects renders once per change to their values", () => {
  let instance!: ReturnType<typeof plot>
  let renders = 0
  const Page = page(Schema.Null, null, (h) =>
    Plot(h, {
      view: (parts) => {
        instance = parts.instance
        const state = parts.stateOf("marker")
        renders++
        return parts
          .marker(h.div)
          .class(`x-${state.point.x}-${state.points[0]!.x}`)
      },
    })
  )
  return mounted(Page, (app) =>
    Effect.gen(function* () {
      expect(app.querySelector(".x-0-0")).not.toBeNull()
      expect(renders).toBe(1)

      instance.api.move(4)
      yield* tick
      expect(app.querySelector(".x-4-4")).not.toBeNull()
      expect(renders).toBe(2)

      instance.api.rename("Sprint")
      yield* tick
      expect(renders).toBe(2)
    })
  )
})

const meter = definePrimitive({
  name: "state-from-props",
  state: (_options: {}) => ({ amount: 5 }),
  api: () => ({}),
  slots: (slot) => ({
    text: slot<{ unit?: string }, { label: string }>({
      props: { unit: "value" },
      state: (state, { props }) => ({
        label: `${state.amount}${props.unit ?? ""}`,
      }),
    }),
  }),
})

const Meter = createParts(meter, { text: "span" })

it("two elements of one part each read the state their own props make", () => {
  const Page = page(Schema.Null, null, (h) =>
    h.div.class("meter").children(
      Meter(h, {
        view: (parts) =>
          h.div.children(
            parts
              .text(h.span.key("plain"), {})
              .children(parts.stateOf("text", {}).label),
            parts
              .text(h.span.key("kg"), { unit: "kg" })
              .children(parts.stateOf("text", { unit: "kg" }).label)
          ),
      })
    )
  )
  return mounted(Page, (app) =>
    Effect.sync(() => {
      expect(
        [...app.querySelectorAll(".meter span")].map((el) => el.textContent)
      ).toEqual(["5", "5kg"])
    })
  )
})

const selectable = definePrimitive({
  name: "selectable-cell",
  state: (_options: {}) => ({ active: "a" }),
  api: ({ store }) => ({
    activate: (active: string) => store.set({ active }),
  }),
  slots: (slot) => ({
    cell: slot<{ value: string }, { active: boolean }>({
      props: { value: "string" },
      selects: selects({ active: ({ props }) => [props.value] }),
      present: () => true,
      attrs: (state, { props }) => ({
        "data-active": state.active === props.value ? "" : undefined,
      }),
    }),
  }),
})

const Selectable = createParts(selectable, { cell: "div" })

// The view runs again for an unrelated change, then for a new value, as
// Solid's memo re-runs with a new closure.
it("a part keeps following props after the view that read it runs again with new props", () => {
  let instance!: ReturnType<typeof selectable>
  const Model = Schema.Struct({ bump: Schema.Number, value: Schema.String })
  const Page = page(Model, { bump: 0, value: "a" }, (h, model) =>
    h.div(
      h.button
        .class("bump")
        .on("click", () => ({
          _tag: "Set" as const,
          model: { ...model, bump: model.bump + 1 },
        }))
        .children("Bump"),
      h.button
        .class("b")
        .on("click", () => ({
          _tag: "Set" as const,
          model: { ...model, value: "b" },
        }))
        .children("B"),
      Selectable(h, {
        view: (parts) => {
          instance = parts.instance
          const shown = parts.present("cell", { value: model.value })
          return parts
            .cell(h.div, { value: model.value })
            .class("cell")
            .attr("data-shown", `${shown} ${model.bump}`)
        },
      })
    )
  )
  return mounted(Page, (app) =>
    Effect.gen(function* () {
      app.querySelector<HTMLElement>(".bump")!.click()
      yield* tick
      app.querySelector<HTMLElement>(".b")!.click()
      yield* tick
      instance.api.activate("c")
      yield* tick
      instance.api.activate("b")
      yield* tick
      expect(app.querySelector(".cell")!.hasAttribute("data-active")).toBe(true)
    })
  )
})

const styled = definePrimitive({
  name: "styled-marker",
  state: (_options: {}) => ({ x: 0 }),
  api: ({ store }) => ({
    move: (x: number) => store.set({ x }),
  }),
  slots: (slot) => ({
    marker: slot<{}, { x: number }>({
      state: (state) => ({ x: state.x }),
      attrs: () => ({ style: "--own:1" }),
    }),
  }),
})

const Styled = createParts(styled, { marker: "div" })

it("a style from the part's state runs once per change on a part that writes its own style", () => {
  let instance!: ReturnType<typeof styled>
  let calls = 0
  const Page = page(Schema.Null, null, (h) =>
    Styled(h, {
      view: (parts) => {
        instance = parts.instance
        const state = parts.stateOf("marker")
        calls++
        return parts
          .marker(h.div)
          .class("marker")
          .style({ "--user": String(state.x) })
      },
    })
  )
  return mounted(Page, (app) =>
    Effect.gen(function* () {
      const el = app.querySelector<HTMLElement>(".marker")!
      expect(calls).toBe(1)
      expect(el.style.getPropertyValue("--own")).toBe("1")
      expect(el.style.getPropertyValue("--user")).toBe("0")

      instance.api.move(5)
      yield* tick
      expect(calls).toBe(2)
      expect(el.style.getPropertyValue("--user")).toBe("5")
    })
  )
})
