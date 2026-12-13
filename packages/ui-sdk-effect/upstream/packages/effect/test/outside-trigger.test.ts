// A connected trigger given a controller connects to that controller's
// component, even inside another component of the same kind, once that one
// mounts.
import { UiSchema, type Component, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { describe, expect, it, vi } from "vitest"
import { ConnectedDialog, createDialogController, Dialog } from "../src/dialog"
import { ConnectedDrawer, createDrawerController, Drawer } from "../src/drawer"
import {
  ConnectedFileInput,
  createFileInputController,
  FileInput,
} from "../src/file-input"
import {
  ConnectedHoverCard,
  createHoverCardController,
  HoverCard,
} from "../src/hover-card"
import { ConnectedMenu, createMenuController, Menu } from "../src/menu"
import {
  ConnectedPopover,
  createPopoverController,
  Popover,
} from "../src/popover"
import { contents } from "../src/primitive"
import { ConnectedSelect, createSelectController, Select } from "../src/select"
import {
  ConnectedTooltip,
  createTooltipController,
  Tooltip,
  type TooltipController,
} from "../src/tooltip"
import { mounted, tick } from "./helpers"

HTMLElement.prototype.showPopover ??= function () {}
HTMLElement.prototype.hidePopover ??= function () {}

type H = Html.H<never>
type Node = View.Input<never, any>
type Controller = { open: () => void; isOpen: () => boolean }

const app = (view: (h: H) => Node) =>
  Html.component({
    name: "App",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => h.div.children(view(h)),
  })

// A component of each kind: the root given a controller and children, its
// connected trigger, and, for a tooltip, its content.
type Case = {
  name: string
  controller: () => Controller
  root: (h: H, key: string, controller: object, children: Node) => Node
  trigger: (h: H, controller: object) => Node
  content?: (h: H, key: string, controller: object) => Node
  opened?: (el: Element) => boolean
}

// The roots all take a controller and a view of their own; their types
// differ only in their parts.
const rootOf =
  (Root: any) => (h: H, key: string, controller: object, children: Node) =>
    Root(h, {
      key,
      props: { controller },
      view: () => contents(h).children(children),
    })

const triggerOf = (Connected: any) => (h: H, controller: object) =>
  Connected(h, {
    key: "trigger",
    props: { controller },
    view: (remote: any) =>
      remote.trigger(h.button).attr("id", "trigger").children("Open"),
  })

const cases: Case[] = [
  {
    name: "dialog",
    controller: createDialogController,
    root: rootOf(Dialog),
    trigger: triggerOf(ConnectedDialog),
  },
  {
    name: "drawer",
    controller: createDrawerController,
    root: rootOf(Drawer),
    trigger: triggerOf(ConnectedDrawer),
  },
  {
    name: "popover",
    controller: createPopoverController,
    root: rootOf(Popover),
    trigger: triggerOf(ConnectedPopover),
  },
  {
    name: "menu",
    controller: createMenuController,
    root: rootOf(Menu),
    trigger: triggerOf(ConnectedMenu),
  },
  {
    name: "tooltip",
    controller: createTooltipController,
    root: rootOf(Tooltip),
    trigger: triggerOf(ConnectedTooltip),
    opened: (el) => el.getAttribute("aria-describedby") === "other-content",
    content: (h, key, controller) =>
      Tooltip(h, {
        key,
        props: { controller: controller as TooltipController },
        view: (tooltip) =>
          contents(h).children(
            tooltip.present("content")
              ? tooltip.content(h.div).attr("id", "other-content")
              : null
          ),
      }),
  },
  {
    name: "hover card",
    controller: createHoverCardController,
    root: rootOf(HoverCard),
    trigger: triggerOf(ConnectedHoverCard),
  },
]

describe.each(cases)(
  "a $name trigger inside another $name",
  ({
    controller,
    root,
    trigger,
    content,
    opened = (el) => el.hasAttribute("data-open"),
  }) => {
    it("connects to the one its controller names", () => {
      const around = controller()
      const other = controller()
      return mounted(
        app((h) =>
          contents(h).children(
            root(h, "around", around, trigger(h, other)),
            content ? content(h, "other", other) : root(h, "other", other, null)
          )
        ),
        (view) =>
          Effect.gen(function* () {
            other.open()
            yield* tick
            expect(opened(view.querySelector("#trigger")!)).toBe(true)
            expect(around.isOpen()).toBe(false)
          })
      )
    })
  }
)

it("a dialog trigger inside one dialog opens the dialog its controller names", () => {
  const around = createDialogController()
  const other = createDialogController()
  return mounted(
    app((h) =>
      contents(h).children(
        rootOf(Dialog)(
          h,
          "around",
          around,
          triggerOf(ConnectedDialog)(h, other)
        ),
        Dialog(h, {
          key: "other",
          props: { controller: other },
          view: (dialog) =>
            contents(h).children(
              dialog.present("content")
                ? dialog.content(h.div).attr("id", "other-content")
                : null
            ),
        })
      )
    ),
    (view) =>
      Effect.gen(function* () {
        const trigger = view.querySelector<HTMLElement>("#trigger")!
        trigger.click()
        yield* tick
        expect({ other: other.isOpen(), around: around.isOpen() }).toEqual({
          other: true,
          around: false,
        })
        expect(trigger.getAttribute("aria-controls")).toBe("other-content")
      })
  )
})

it("a popover trigger inside one popover opens the popover its controller names", () => {
  const around = createPopoverController()
  const other = createPopoverController()
  return mounted(
    app((h) =>
      contents(h).children(
        rootOf(Popover)(
          h,
          "around",
          around,
          triggerOf(ConnectedPopover)(h, other)
        ),
        Popover(h, {
          key: "other",
          props: { controller: other },
          view: (popover) =>
            contents(h).children(
              popover.present("content")
                ? popover.content(h.div).attr("id", "other-content")
                : null
            ),
        })
      )
    ),
    (view) =>
      Effect.gen(function* () {
        const trigger = view.querySelector<HTMLElement>("#trigger")!
        trigger.click()
        yield* tick
        expect({ other: other.isOpen(), around: around.isOpen() }).toEqual({
          other: true,
          around: false,
        })
        expect(trigger.getAttribute("aria-controls")).toBe("other-content")
      })
  )
})

// A select whose connected trigger shows the value, or the placeholder, of
// the select its controller names.
const selects = (around: object, other: object) =>
  app((h) =>
    contents(h).children(
      Select(h, {
        key: "around",
        props: { items: ["apple", "banana"], ...around },
        view: () =>
          contents(h).children(
            ConnectedSelect(h, {
              props: {
                controller: (other as { controller: object }).controller,
              },
              view: (remote) =>
                remote
                  .trigger(h.button)
                  .attr("id", "trigger")
                  .children(
                    remote
                      .value(h.span)
                      .children(
                        remote.instance
                          ? remote.stateOf("value")!.placeholder
                            ? (remote.instance.get().placeholder ?? "")
                            : remote.stateOf("value")!.label
                          : ""
                      )
                  ),
            })
          ),
      }),
      Select(h, {
        key: "other",
        props: { items: ["apple", "banana"], ...other },
        view: () => contents(h),
      })
    )
  )

it("a select trigger inside one select shows the value of the select its controller names", () => {
  const controller = createSelectController<string>()
  return mounted(
    selects({ defaultValue: "apple" }, { controller, defaultValue: "banana" }),
    (view) =>
      Effect.sync(() => {
        expect(view.querySelector("#trigger")!.textContent).toBe("banana")
      })
  )
})

it("a select trigger inside one select shows the placeholder of the select its controller names", () => {
  const controller = createSelectController<string>()
  return mounted(
    selects({ placeholder: "Around" }, { controller, placeholder: "Other" }),
    (view) =>
      Effect.sync(() => {
        expect(view.querySelector("#trigger")!.textContent).toBe("Other")
      })
  )
})

it("a file input trigger inside one file input opens the picker of the one its controller names", () => {
  const other = createFileInputController()
  return mounted(
    app((h) =>
      contents(h).children(
        FileInput(h, {
          key: "around",
          props: { name: "around" },
          view: (input) =>
            input.root(h.div).children(
              ConnectedFileInput(h, {
                key: "trigger",
                props: { controller: other },
                view: (remote) =>
                  remote
                    .trigger(h.button)
                    .attr("id", "trigger")
                    .children("Browse"),
              }),
              input.input(h.input.key("input"))
            ),
        }),
        FileInput(h, {
          key: "other",
          props: { controller: other, name: "other" },
          view: (input) => input.root(h.div).children(input.input(h.input)),
        })
      )
    ),
    (view) =>
      Effect.sync(() => {
        const picked: string[] = []
        const pick = vi
          .spyOn(HTMLInputElement.prototype, "click")
          .mockImplementation(function (this: HTMLInputElement) {
            picked.push(this.name)
          })
        view.querySelector<HTMLElement>("#trigger")!.click()
        pick.mockRestore()
        expect(picked).toEqual(["other"])
      })
  )
})

it("a trigger inside its own popover, given that popover's controller, keeps its element and focus", () => {
  const shared = createPopoverController()
  return mounted(
    app((h) =>
      Popover(h, {
        props: { controller: shared },
        view: () =>
          contents(h).children(
            ConnectedPopover(h, {
              props: { controller: shared },
              view: (remote) => remote.trigger(h.button).children("Open"),
            })
          ),
      })
    ),
    (view) =>
      Effect.gen(function* () {
        const trigger = view.querySelector("button")!
        trigger.focus()
        yield* tick
        expect(view.querySelector("button")).toBe(trigger)
        expect(document.activeElement).toBe(trigger)
      })
  )
})

const Removed = UiSchema.TaggedEnum({ Removed: { row: Schema.String } })

it("removing a row whose trigger names a menu's controller leaves the menu working", () => {
  const menu = createMenuController()
  const Rows = Html.component({
    name: "Rows",
    model: Schema.Array(Schema.String),
    message: Removed,
  }).make({
    init: () => ["a", "b"],
    update: ($, { row }) => $.model.filter((each) => each !== row),
    view: (h, rows) =>
      h.div.children(
        h.output
          .class("remove")
          .on("click", () => Removed.Removed({ row: "a" })),
        ...rows.map((row) =>
          ConnectedMenu(h, {
            key: row,
            props: { controller: menu },
            view: (remote) => remote.trigger(h.button).children(row),
          })
        ),
        Menu(h, {
          key: "menu",
          props: { controller: menu },
          view: () => contents(h),
        })
      ),
  })
  return mounted(Rows as Component.Any, (view) =>
    Effect.gen(function* () {
      view.querySelector<HTMLElement>(".remove")!.click()
      yield* tick
      expect(
        [...view.querySelectorAll("button")].map((button) => button.textContent)
      ).toEqual(["b"])
    })
  )
})
