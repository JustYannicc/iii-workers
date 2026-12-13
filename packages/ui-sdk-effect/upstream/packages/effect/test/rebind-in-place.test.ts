import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { Tabs } from "../src/tabs"
import { mounted, tick } from "./helpers"

// Tabs keyed by their place, so reversing them keeps each element and hands
// it a new value, as Solid's unkeyed `For` does.
const Numbers = Html.component({
  name: "Numbers",
  model: Schema.Array(Schema.String),
  message: Schema.TaggedUnion({ Reversed: {} }),
}).make({
  init: () => ["one", "two", "three"],
  update: ($) => [...$.model].reverse(),
  view: (h, values) =>
    h.div(
      h.button
        .class("reverse")
        .on("click", () => ({ _tag: "Reversed" as const }))
        .children("Reverse"),
      Tabs(h, {
        props: { defaultValue: "one" },
        view: (tabs) =>
          tabs
            .list(h.div)
            .attr("aria-label", "Numbers")
            .children(
              ...values.map((value, index) =>
                tabs.tab(h.button.key(String(index)), { value }).children(value)
              )
            ),
      })
    ),
})

it("tabs reversed in place keep arrow keys moving through every tab", () =>
  mounted(Numbers, (app) =>
    Effect.gen(function* () {
      const before = [...app.querySelectorAll<HTMLElement>('[role="tab"]')]
      app.querySelector<HTMLElement>(".reverse")!.click()
      yield* tick
      const tabs = [...app.querySelectorAll<HTMLElement>('[role="tab"]')]
      // The same elements, now in reverse.
      expect(tabs.every((tab, index) => tab === before[index])).toBe(true)
      expect(tabs.map((tab) => tab.textContent)).toEqual([
        "three",
        "two",
        "one",
      ])
      tabs[0]!.click()
      tabs[0]!.focus()
      yield* tick
      const reached: string[] = []
      for (let i = 0; i < 3; i++) {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
        )
        yield* tick
        reached.push(document.activeElement!.textContent!)
      }
      expect(reached).toEqual(["two", "one", "three"])
    })
  ))
