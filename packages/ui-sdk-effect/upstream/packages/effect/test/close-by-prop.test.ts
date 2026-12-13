// A popup its parent closes through `open` leaves the page and reports the
// close complete, like one closed from inside.
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, test } from "vitest"
import { Autocomplete } from "../src/autocomplete"
import { Combobox } from "../src/combobox"
import { Menu } from "../src/menu"
import { Popover } from "../src/popover"
import { contents } from "../src/primitive"
import { Select } from "../src/select"
import { mounted } from "./helpers"

// happy-dom has no top layer.
HTMLElement.prototype.showPopover ??= function () {}
HTMLElement.prototype.hidePopover ??= function () {}

type H = Html.H<{ readonly _tag: "Opened"; readonly open: boolean }>
type Props = {
  open: boolean
  onOpenChangeComplete: (open: boolean) => void
}

const popups: Record<string, (h: H, props: Props) => unknown> = {
  autocomplete: (h, props) =>
    Autocomplete(h, {
      props,
      view: (autocomplete) =>
        contents(h).children(
          autocomplete.input(h.input).attr("aria-label", "Fruit"),
          autocomplete.present("content")
            ? autocomplete
                .content(h.div)
                .children(
                  autocomplete
                    .item(h.div.key("apple"), { value: "apple" })
                    .children("Apple")
                )
            : null
        ),
    }),
  combobox: (h, props) =>
    Combobox(h, {
      props,
      view: (combobox) =>
        contents(h).children(
          combobox.input(h.input).attr("aria-label", "Fruit"),
          combobox.present("content")
            ? combobox
                .content(h.div)
                .children(
                  combobox
                    .item(h.div.key("apple"), { value: "apple" })
                    .children("Apple")
                )
            : null
        ),
    }),
  menu: (h, props) =>
    Menu(h, {
      props,
      view: (menu) =>
        contents(h).children(
          menu.trigger(h.button).children("Actions"),
          menu.present("content")
            ? menu
                .content(h.div)
                .children(
                  menu
                    .item(h.div.key("copy"), { value: "copy" })
                    .children("Copy")
                )
            : null
        ),
    }),
  popover: (h, props) =>
    Popover(h, {
      props,
      view: (popover) =>
        contents(h).children(
          popover.trigger(h.button).children("Details"),
          popover.present("content")
            ? popover
                .content(h.div)
                .attr("aria-label", "Details")
                .children("Text")
            : null
        ),
    }),
  select: (h, props) =>
    Select(h, {
      props,
      view: (select) =>
        contents(h).children(
          select.trigger(h.button).children("Fruit"),
          select.present("content")
            ? select
                .content(h.div)
                .children(
                  select
                    .item(h.div.key("apple"), { value: "apple" })
                    .children("Apple")
                )
            : null
        ),
    }),
}

// A select keeps its list in the page hidden once it closes, so typing on the trigger finds its items.
const shownContent = () =>
  document.querySelectorAll('[data-slot$="-content"]:not([hidden])').length
// Waits until `done` holds, like an open that completes a frame and a task after it shows.
const until = (done: () => boolean) =>
  Effect.promise(async () => {
    for (let i = 0; i < 50 && !done(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  })

test.each(Object.keys(popups))(
  "%s closed by its parent leaves the page and reports it",
  (kind) => {
    const completed: boolean[] = []
    const onOpenChangeComplete = (open: boolean) => void completed.push(open)
    const App = Html.component({
      name: "App",
      model: Schema.Boolean,
      message: Schema.TaggedUnion({ Opened: { open: Schema.Boolean } }),
    }).make({
      init: () => false,
      update: ($, message) => $.set(message.open),
      view: (h, open) =>
        h.div.children(
          h.button
            .class("open")
            .on("click", () => ({ _tag: "Opened" as const, open: true })),
          h.button
            .class("close")
            .on("click", () => ({ _tag: "Opened" as const, open: false })),
          popups[kind]!(h, { open, onOpenChangeComplete }) as never
        ),
    })
    return mounted(App, (app) =>
      Effect.gen(function* () {
        app.querySelector<HTMLElement>(".open")!.click()
        yield* until(() => completed.length === 1)
        const opened = shownContent()
        app.querySelector<HTMLElement>(".close")!.click()
        yield* until(() => completed.length === 2)
        expect({ opened, closed: shownContent(), completed }).toEqual({
          opened: 1,
          closed: 0,
          completed: [true, false],
        })
      })
    )
  }
)
