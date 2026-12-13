import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { contents } from "../src/primitive"
import {
  ConnectedSelect,
  createSelectController,
  Select,
  type SelectValueState,
} from "../src/select"
import { mounted, tick } from "./helpers"

// What Solid's class, style and render callbacks read, as attributes, with
// placeholder state while the connected value has none.
const fromState = (state: SelectValueState | undefined) => {
  const shown = state ?? {
    value: null,
    label: "",
    labels: [],
    placeholder: true,
  }
  return {
    class: `value-${shown.label.toLowerCase()}`,
    style: `--labels:${shown.labels.length}`,
    "data-labels": String(shown.labels.length),
    "data-value": shown.value === null ? "empty" : "selected",
    "data-placeholder": String(shown.placeholder),
  }
}

it.each([false, true])(
  "an external value follows its controller after rendering with placeholder state, custom children: %s",
  (customChildren) => {
    const controller = createSelectController<string>()
    const Page = Html.component({
      name: "Page",
      model: Schema.Boolean,
      message: Schema.TaggedUnion({ Connected: {} }),
    }).make({
      init: () => false,
      update: () => true,
      view: (h, connected) =>
        h.div(
          h.button
            .class("connect")
            .on("click", () => ({ _tag: "Connected" as const }))
            .children("Connect"),
          ConnectedSelect(h, {
            key: "trigger",
            props: { controller },
            view: (remote) => {
              const state = remote.stateOf("value")
              return remote.trigger(h.button).children(
                remote
                  .value(h.span)
                  .attrs(fromState(state))
                  .children(
                    customChildren
                      ? `Choices: ${state?.labels.join(", ") || "none"}`
                      : state && !state.placeholder
                        ? state.label
                        : "Pick"
                  )
              )
            },
          }),
          connected
            ? Select(h, {
                key: "select",
                props: {
                  controller,
                  items: ["Apple", "Pear"],
                  defaultValue: "Apple",
                },
                view: () => contents(h),
              })
            : null
        ),
    })
    return mounted(Page, (app) =>
      Effect.gen(function* () {
        const value = () => app.querySelector<HTMLSpanElement>("button span")!
        expect(value().textContent).toBe(
          customChildren ? "Choices: none" : "Pick"
        )
        expect(value().className).toBe("value-")
        expect(value().style.getPropertyValue("--labels")).toBe("0")
        expect(value().dataset).toMatchObject({
          labels: "0",
          value: "empty",
          placeholder: "true",
        })

        app.querySelector<HTMLElement>(".connect")!.click()
        yield* tick
        expect(value().textContent).toBe(
          customChildren ? "Choices: Apple" : "Apple"
        )
        expect(value().className).toBe("value-apple")
        expect(value().style.getPropertyValue("--labels")).toBe("1")
        expect(value().dataset).toMatchObject({
          labels: "1",
          value: "selected",
          placeholder: "false",
        })

        controller.setValue("Pear")
        yield* tick
        expect(value().textContent).toBe(
          customChildren ? "Choices: Pear" : "Pear"
        )
        expect(value().className).toBe("value-pear")
      })
    )
  }
)
