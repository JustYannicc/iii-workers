// Compiled by `pnpm typecheck`, never run. Each `@ts-expect-error` fails the
// build if its line stops being an error.
import { Html } from "effect/ui/html"
import { AlertDialog } from "../src/alert-dialog"
import { Dialog } from "../src/dialog"
import { Drawer } from "../src/drawer"
import { HoverCard } from "../src/hover-card"
import { Menu } from "../src/menu"
import { Popover } from "../src/popover"
import { Tooltip } from "../src/tooltip"

declare const h: Html.H<never>

// A content part's state has no type argument: its payload is unknown, so
// the view checks its type before it reads it.
const payloads = [
  Tooltip(h, {
    view: (tooltip) => {
      const payload = tooltip.stateOf("content").payload
      // @ts-expect-error An unknown payload has no `count`.
      return h.div.children(String(payload.count))
    },
  }),
  Popover(h, {
    view: (popover) => {
      const payload = popover.stateOf("content").payload
      // @ts-expect-error An unknown payload has no `count`.
      return h.div.children(String(payload.count))
    },
  }),
  HoverCard(h, {
    view: (card) => {
      const payload = card.stateOf("content").payload
      // @ts-expect-error An unknown payload has no `count`.
      return h.div.children(String(payload.count))
    },
  }),
  Dialog(h, {
    view: (dialog) => {
      const payload = dialog.stateOf("content").payload
      // @ts-expect-error An unknown payload has no `count`.
      return h.div.children(String(payload.count))
    },
  }),
  AlertDialog(h, {
    view: (dialog) => {
      const payload = dialog.stateOf("content").payload
      // @ts-expect-error An unknown payload has no `count`.
      return h.div.children(String(payload.count))
    },
  }),
  Drawer(h, {
    view: (drawer) => {
      const payload = drawer.stateOf("content").payload
      // @ts-expect-error An unknown payload has no `count`.
      return h.div.children(String(payload.count))
    },
  }),
  Menu(h, {
    view: (menu) => {
      const payload = menu.stateOf("content").payload
      // @ts-expect-error An unknown payload has no `count`.
      return h.div.children(String(payload.count))
    },
  }),
]

export { payloads }
