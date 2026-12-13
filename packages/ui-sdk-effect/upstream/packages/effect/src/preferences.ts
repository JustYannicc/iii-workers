import { Component, Mount, Subscription } from "effect/ui"
import type { PreferenceLike } from "@ui-sdk/core"
import { Effect, Queue, Schema, Stream } from "effect"

// Follows the preferences an element shows for as long as it lives: global
// ones on `<html>`, the rest on the element. A new list starts over.
const FollowPreferences = Mount.make(
  "UiSdk.Preferences",
  { args: { preferences: Schema.Any } },
  (node: HTMLElement, _args, changes) => {
    let stop = () => {}
    const follow = (list: readonly PreferenceLike[]) => {
      stop()
      const write = () => {
        for (const preference of list) {
          ;(preference.global ? document.documentElement : node).setAttribute(
            preference.attribute,
            preference.get().value
          )
        }
      }
      // Subscribing first reads back what was saved.
      const stops = list.map((preference) => preference.subscribe(write))
      write()
      stop = () => stops.forEach((each) => each())
    }
    return Stream.runForEach(changes, ({ preferences }) =>
      Effect.sync(() => follow(preferences as readonly PreferenceLike[]))
    ).pipe(
      Effect.ensuring(Effect.sync(() => stop())),
      Effect.as(Component.noop)
    )
  }
)

type PreferencesElement = {
  style(style: { readonly display: string }): PreferencesElement
  onMount(mount: ReturnType<typeof FollowPreferences>): PreferencesElement
}

/**
 * Options of `Preferences`.
 * @experimental
 */
type PreferencesOptions = {
  /** The preferences to show, from `createPreference` or `createColorScheme`. */
  readonly preferences: readonly PreferenceLike[]
}

/**
 * Shows preferences on `data-*` attributes, so CSS styles by them: global
 * ones on `<html>`, the rest on the `div` it returns, which has
 * `display: contents`. The server renders each one's default, and the saved
 * values replace them once the page runs. For the first paint, render
 * `preferencesScript(preferences)` from `@ui-sdk/core` in a `<script>` in
 * your document's `<head>`, which shows saved global ones before the page
 * loads.
 * @example
 * ```ts
 * Preferences(h, { preferences: [view] }).children(files)
 * ```
 * @experimental
 */
function Preferences<Div>(
  h: {
    readonly div: { attrs(attributes: Readonly<Record<string, string>>): Div }
  },
  options: PreferencesOptions
) {
  const shown: Record<string, string> = { "data-slot": "preferences" }
  for (const preference of options.preferences) {
    if (!preference.global) {
      shown[preference.attribute] = preference.initialState.value
    }
  }
  return (h.div.attrs(shown) as PreferencesElement & Div)
    .style({ display: "contents" })
    .onMount(FollowPreferences({ preferences: options.preferences })) as Div
}

/**
 * A Subscription that sends `toMessage(state)` with a preference's state,
 * like `{ value: "dark" }`, or a color scheme's: the saved one as soon as
 * the page runs, then each change. Start the Model from
 * `preference.initialState`, which the server renders, so the page hydrates
 * without a mismatch.
 * @example
 * ```ts
 * subscriptions: () => [
 *   preferenceSubscription(view, (state) => Message.ChangedView(state)),
 * ]
 * ```
 * @experimental
 */
function preferenceSubscription<State extends object, Msg>(
  preference: {
    readonly attribute: string
    get: () => State
    subscribe: (listener: () => void) => () => void
  },
  toMessage: (state: State) => Msg
) {
  return Subscription.make(
    `ui-sdk-preference:${preference.attribute}`,
    Stream.callback<Msg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const send = () => {
            Queue.offerUnsafe(queue, toMessage(preference.get()))
          }
          // Subscribing first reads back what was saved.
          const stop = preference.subscribe(send)
          send()
          return stop
        }),
        (stop) => Effect.sync(stop)
      )
    )
  )
}

export { Preferences, type PreferencesOptions, preferenceSubscription }
