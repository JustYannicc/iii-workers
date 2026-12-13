import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { createAgent } from "../src/agent"
import { Popover } from "../src/popover"
import { contents } from "../src/primitive"
import { Switch } from "../src/switch"
import { mounted, tick } from "./helpers"

HTMLElement.prototype.showPopover ??= function () {}
HTMLElement.prototype.hidePopover ??= function () {}

const Message = UiSchema.TaggedEnum({
  Opened: { open: Schema.Boolean },
})

const App = Html.component({
  name: "App",
  model: Schema.Boolean,
  message: Message,
}).make({
  init: () => true,
  update: ($, message) =>
    Message.match(message, { Opened: ({ open }) => $.set(open) }),
  view: (h, open) =>
    h.div.children(
      h.button
        .class("close")
        .on("click", () => Message.Opened({ open: false }))
        .children("Close"),
      Popover(h, {
        props: { open },
        onEmit: (event) =>
          event._tag === "OpenChange"
            ? Message.Opened({ open: event.args[0] })
            : undefined,
        view: (popover) =>
          contents(h).children(
            popover.trigger(h.button).children("Link settings"),
            popover.present("content")
              ? popover.content(h.div).children(
                  Switch(h, {
                    key: "comments",
                    props: { defaultChecked: true },
                    view: (s) =>
                      s.root(h.button).attr("aria-label", "Allow comments"),
                  }),
                  Switch(h, {
                    key: "expire",
                    view: (s) =>
                      s.root(h.button).attr("aria-label", "Expire in 7 days"),
                  })
                )
              : null
          ),
      })
    ),
})

test("controls that leave the page together are listed in their order on it", () =>
  mounted(App, (app) =>
    Effect.gen(function* () {
      const agent = createAgent()
      agent.snapshot()
      app.querySelector<HTMLElement>(".close")!.click()
      yield* tick
      expect(
        agent
          .snapshot()
          .filter((entry) => entry.offPage)
          .map((entry) => entry.label)
      ).toEqual(["Allow comments", "Expire in 7 days"])
    })
  ))
