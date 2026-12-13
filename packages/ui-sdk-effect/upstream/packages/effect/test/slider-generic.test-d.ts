// Compiled by `pnpm typecheck`, never run. Slider isn't generic here, as
// Solid's is, so its callbacks' value is either shape, with nothing beside it.
import type { Html } from "effect/ui/html"
import { Slider } from "../src/slider"

declare const h: Html.H<never>

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false
const exactly = <T, Expected>(_value: T, _same: Equal<T, Expected>) => {}

const one = Slider(h, {
  props: {
    defaultValue: 50,
    onValueChange: (value) =>
      exactly<typeof value, number | number[]>(value, true),
  },
  view: (slider) => slider.root(h.div),
})
const range = Slider(h, {
  props: {
    defaultValue: [20, 80],
    onValueCommit: (value) =>
      exactly<typeof value, number | number[]>(value, true),
  },
  view: (slider) => slider.root(h.div),
})
const wrong = Slider(h, {
  // @ts-expect-error Values are numbers.
  props: { value: "50" },
  view: (slider) => slider.root(h.div),
})

export { one, range, wrong }
