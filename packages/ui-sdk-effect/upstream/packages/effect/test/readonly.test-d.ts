// Compiled by `pnpm typecheck`, never run. Each `@ts-expect-error` fails the
// build if its line stops being an error.
import type { Html } from "effect/ui/html"
import { Autocomplete } from "../src/autocomplete"
import { Combobox } from "../src/combobox"
import { DatePicker } from "../src/date-picker"
import { NumberInput } from "../src/number-input"

declare const h: Html.H<never>

// The core never sees a part's `readonly`: `readOnly` goes in `props`.
const numberInput = NumberInput(h, {
  view: (input) =>
    // @ts-expect-error
    input.control(h.input, { readonly: true }),
})
const combobox = Combobox(h, {
  view: (input) =>
    // @ts-expect-error
    input.input(h.input, { readonly: true }),
})
const autocomplete = Autocomplete(h, {
  view: (input) =>
    // @ts-expect-error
    input.input(h.input, { readonly: true }),
})
const datePicker = DatePicker(h, {
  view: (input) =>
    // @ts-expect-error
    input.input(h.input, { readonly: true }),
})
// `readOnly` in `props` is fine.
const readOnly = NumberInput(h, {
  props: { readOnly: true },
  view: (input) => input.control(h.input),
})

export { autocomplete, combobox, datePicker, numberInput, readOnly }
