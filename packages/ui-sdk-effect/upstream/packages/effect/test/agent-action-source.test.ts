import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { createAgent } from "../src/agent"
import { Command } from "../src/command"
import { Menu } from "../src/menu"
import { contents } from "../src/primitive"
import { mounted } from "./helpers"

Element.prototype.getAnimations ??= () => []
Element.prototype.scrollIntoView ??= () => {}
HTMLElement.prototype.showPopover ??= function () {}
HTMLElement.prototype.hidePopover ??= function () {}

const Message = UiSchema.TaggedEnum({ Heard: { source: Schema.String } })
const sourceOf = (details: unknown) =>
  Message.Heard({ source: (details as { source: string }).source })

const MenuApp = Html.component({
  name: "MenuApp",
  model: Schema.Array(Schema.String),
  message: Message,
}).make({
  init: () => [],
  update: ($, message) => $.set([...$.model, message.source]),
  view: (h, sources) =>
    h.div.children(
      h.output.children(sources.join(",")),
      Menu(h, {
        onEmit: (event) =>
          event._tag === "Action" || event._tag === "ItemSelect"
            ? sourceOf(event.args[1])
            : undefined,
        view: (menu) =>
          contents(h).children(
            menu.trigger(h.button).children("Actions"),
            menu.present("content")
              ? menu.content(h.div).children(
                  menu
                    .item(h.div.key("archive"), {
                      value: "archive",
                      onSelect: () => {},
                    })
                    .children("Archive")
                )
              : null
          ),
      })
    ),
})

const CommandApp = Html.component({
  name: "CommandApp",
  model: Schema.Array(Schema.String),
  message: Message,
}).make({
  init: () => [],
  update: ($, message) => $.set([...$.model, message.source]),
  view: (h, sources) =>
    h.div.children(
      h.output.children(sources.join(",")),
      Command(h, {
        onEmit: (event) =>
          event._tag === "Action" || event._tag === "ItemSelect"
            ? sourceOf(event.args[1])
            : undefined,
        view: (command) =>
          command.root(h.div).children(
            command.input(h.input).attr("aria-label", "Search commands"),
            command.list(h.div).children(
              command
                .item(h.div.key("calendar"), {
                  value: "calendar",
                  onSelect: () => {},
                })
                .children("Calendar")
            )
          ),
      })
    ),
})

test("a menu item's select and the menu's action hear that an agent chose it", () =>
  mounted(MenuApp, (app) =>
    Effect.gen(function* () {
      const result = yield* Effect.promise(() =>
        createAgent().act({
          steps: [{ ref: "Actions", action: "press", args: ["Archive"] }],
        })
      )
      expect(result.ok).toBe(true)
      expect(app.querySelector("output")!.textContent).toBe("agent,agent")
    })
  ))

test("a command's select and its action hear that an agent ran it", () =>
  mounted(CommandApp, (app) =>
    Effect.gen(function* () {
      const result = yield* Effect.promise(() =>
        createAgent().act({
          steps: [
            { ref: "Search commands", action: "run", args: ["Calendar"] },
          ],
        })
      )
      expect(result.ok).toBe(true)
      expect(app.querySelector("output")!.textContent).toBe("agent,agent")
    })
  ))
