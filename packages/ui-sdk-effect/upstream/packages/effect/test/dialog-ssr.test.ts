import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import { AlertDialog } from "../src/alert-dialog"
import { ConnectedDialog, createDialogController, Dialog } from "../src/dialog"
import { contents } from "../src/primitive"
import { renderToString } from "./helpers"

const render = (view: (h: Html.H<never>) => View.Content<never, any>) =>
  renderToString(
    Html.component({
      name: "Example",
      model: Schema.Null,
      message: Schema.Never,
    }).make({ init: () => null, update: ($) => $.model, view })
  )

// Runs with no DOM: any access to window or document during render throws.
describe("dialog server rendering", () => {
  const dialog = (open: boolean) => (h: Html.H<never>) =>
    Dialog(h, {
      props: { defaultOpen: open },
      view: (d) => {
        const keys = { shortcut: "mod+k" }
        return contents(h).children(
          d
            .trigger(h.button, keys)
            .children(
              "Edit profile ",
              d.shortcut(h.kbd, keys).children(d.stateOf("shortcut", keys).text)
            ),
          d.present("backdrop") ? d.backdrop(h.div) : null,
          d.present("content")
            ? d
                .content(h.div)
                .children(
                  d.title(h.h2).children("Profile settings"),
                  d.description(h.p).children("Make changes to your profile."),
                  d
                    .close(h.button, { action: () => Promise.resolve() })
                    .children("Save")
                )
            : null
        )
      },
    })

  test("a closed dialog renders its trigger only, with no aria-expanded on a modal trigger", async () => {
    const html = await render(dialog(false))
    expect(typeof window).toBe("undefined")
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).not.toContain("aria-expanded")
    expect(html).not.toContain('role="dialog"')
  })

  test("an open dialog renders in the viewport the app placed, marked as sitting in one", async () => {
    const viewport = { placed: true }
    const html = await render((h) =>
      Dialog(h, {
        props: { defaultOpen: true },
        view: (d) =>
          contents(h).children(
            d.trigger(h.button).children("Read terms"),
            d.present("viewport", viewport)
              ? d
                  .viewport(h.div, viewport)
                  .children(
                    d.present("content")
                      ? d
                          .content(h.div)
                          .children(d.title(h.h2).children("Terms"))
                      : null
                  )
              : null
          ),
      })
    )
    expect(html).toMatch(
      /<div[^>]*data-slot="dialog-viewport"[^>]*><div[^>]*data-slot="dialog-content"/
    )
    expect(html).toMatch(/data-slot="dialog-content"[^>]*\sdata-viewport[\s>]/)
    expect(html).toMatch(/data-slot="dialog-viewport"[^>]*\sdata-open[\s>]/)
  })

  test("the shortcut renders the same on the server and the first client render", async () => {
    const html = await render(dialog(false))
    // Neutral names until the client knows its platform, so hydration never mismatches.
    expect(html).toContain('aria-keyshortcuts="Control+K"')
    expect(html).toContain("Ctrl+K")
  })

  test("an open dialog renders its content in place, modal and visible before hydration", async () => {
    const html = await render(dialog(true))
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).not.toContain("popover=")
    expect(html).toContain("<h2")
  })

  test("an open alert dialog renders its role", async () => {
    const html = await render((h) =>
      AlertDialog(h, {
        props: { defaultOpen: true },
        view: (alert) =>
          contents(h).children(
            alert.trigger(h.button).children("Delete"),
            alert.present("content")
              ? alert
                  .content(h.div)
                  .children(
                    alert.title(h.h2).children("Delete?"),
                    alert.description(h.p).children("It can't be undone."),
                    alert.close(h.button).children("Cancel")
                  )
              : null
          ),
      })
    )
    expect(html).toContain('role="alertdialog"')
  })

  test("a shortcut renders inside a trigger connected through a controller", async () => {
    const search = createDialogController()
    const html = await render((h) =>
      h.div.children(
        ConnectedDialog(h, {
          key: "trigger",
          props: { controller: search },
          view: (remote) => {
            const keys = { shortcut: "mod+k" }
            return remote
              .trigger(h.button, keys)
              .children(
                "Search ",
                remote
                  .shortcut(h.kbd, keys)
                  .children(remote.stateOf("shortcut", keys)?.text)
              )
          },
        }),
        Dialog(h, {
          key: "dialog",
          props: { controller: search },
          view: (d) =>
            d.present("content")
              ? d.content(h.div).children(d.title(h.h2).children("Search"))
              : contents(h),
        })
      )
    )
    expect(html).toContain("Search")
  })
})
