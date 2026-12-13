// Compiled by `pnpm typecheck`, never run. Each `@ts-expect-error` fails the
// build if its line stops being an error.
import type { Html } from "effect/ui/html"
import { Button, type ButtonOptions } from "../src/button"

declare const h: Html.H<never>
declare const onAction: NonNullable<
  NonNullable<Parameters<typeof Button>[1]["props"]>["action"]
>
declare const onPress: (
  event: Event | undefined,
  details: { source: string }
) => unknown
declare const options: ButtonOptions

// An action typed as Button's, like one passed down from a wrapper's props, fits.
const typed = Button(h, {
  props: { ...options, action: onAction },
  view: (button) => button.root(h.button).children("Save"),
})
const passedDown = Button(h, {
  props: { action: onPress },
  view: (button) => button.root(h.button).children("Save"),
})
const wrongEvent = Button(h, {
  props: {
    // @ts-expect-error A press hands an event that may be missing, not a keyboard one.
    action: (event: KeyboardEvent) => event.key,
  },
  view: (button) => button.root(h.button).children("Save"),
})

export { passedDown, typed, wrongEvent }
