import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { expect, it } from "vitest"
import { contents } from "../src/primitive"
import {
  ConnectedSelect,
  createSelectController,
  Select,
  type SelectValueState,
} from "../src/select"
import { renderToString } from "./helpers"

const page = (view: (h: Html.H<never>) => unknown) =>
  renderToString(
    Html.component({
      name: "Page",
      model: Schema.Null,
      message: Schema.Never,
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: view as never,
    })
  )

// What Solid's class, style and render callbacks read, as attributes.
const fromState = (state: SelectValueState) => ({
  class: state.label.toLowerCase(),
  style: `--labels:${state.labels.length}`,
  "data-value": state.value === null ? "empty" : "selected",
  "data-placeholder": String(state.placeholder),
})

// Solid's value callbacks get placeholder state on the server. Here a
// connected value's state is undefined until its select runs in the page,
// so the view shows the placeholder.
it("an external value has no state on the server, and shows the placeholder", async () => {
  const controller = createSelectController<string>()
  let state: unknown = "unread"
  const html = await page((h) =>
    h.div(
      ConnectedSelect(h, {
        key: "trigger",
        props: { controller },
        view: (remote) => {
          state = remote.stateOf("value")
          return remote.trigger(h.button).children(
            remote
              .value(h.span)
              .class("value-")
              .children(
                state === undefined ? "Pick" : (state as SelectValueState).label
              )
          )
        },
      }),
      Select(h, {
        key: "select",
        props: { controller, items: ["Apple"], defaultValue: "Apple" },
        view: () => contents(h),
      })
    )
  )
  expect(state).toBeUndefined()
  expect(html).toContain('class="value-"')
  expect(html).toContain("Pick")
  expect(html).not.toContain("Apple")
})

it("an internal value renders with its selected state on the server", async () => {
  const html = await page((h) =>
    Select(h, {
      props: { items: ["Apple"], defaultValue: "Apple" },
      view: (select) => {
        const state = select.stateOf("value")
        return select
          .trigger(h.button)
          .children(
            select.value(h.span).attrs(fromState(state)).children(state.label)
          )
      },
    })
  )
  expect(html).toContain('class="apple"')
  expect(html).toContain("--labels:1")
  expect(html).toContain('data-placeholder="false"')
  expect(html).toContain('data-value="selected"')
  expect(html).toContain("Apple")
})
