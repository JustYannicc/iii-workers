import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { fileKey } from "@ui-sdk/core/renderer"
import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import { Field } from "../src/field"
import { FileInput } from "../src/file-input"
import { renderToString } from "./helpers"

const example = (view: (h: Html.H<never>) => View.Content<never, any>) =>
  Html.component({
    name: "Example",
    model: Schema.Null,
    message: Schema.Never,
  }).make({ init: () => null, update: ($) => $.model, view })

// Runs with no DOM: any access to window or document during render throws.
// Boolean attributes may render bare or as `=""`, so matches allow for both.
describe("server rendering a file input", () => {
  test("a named file input renders a file input with its rules, which submits before hydration", async () => {
    const html = await renderToString(
      example((h) =>
        FileInput(h, {
          props: {
            name: "files",
            accept: ["image/*", ".pdf"],
            multiple: true,
            required: true,
          },
          view: (input) =>
            input
              .root(h.div)
              .children(
                input
                  .dropzone(h.div)
                  .children(input.trigger(h.button).children("Browse files")),
                input.input(h.input)
              ),
        })
      )
    )
    expect(typeof window).toBe("undefined")
    expect(html).toContain('data-slot="file-input-dropzone"')
    const [button] = html.match(/<button[^>]*>Browse files<\/button>/) ?? []
    for (const attribute of [
      'type="button"',
      'data-slot="file-input-trigger"',
    ]) {
      expect(button).toContain(attribute)
    }
    const [input] = html.match(/<input[^>]*>/g) ?? []
    for (const attribute of [
      'type="file"',
      'accept="image/*,.pdf"',
      'name="files"',
      'aria-hidden="true"',
      'tabindex="-1"',
    ]) {
      expect(input).toContain(attribute)
    }
    expect(input).toMatch(/\smultiple[\s>=]/)
    expect(input).toMatch(/\srequired[\s>=]/)
  })

  test("capture and directory reach the input", async () => {
    const html = await renderToString(
      example((h) =>
        h.div.children(
          FileInput(h, {
            key: "photo",
            props: { capture: "environment" },
            view: (input) =>
              input
                .root(h.div)
                .children(
                  input.trigger(h.button).children("Photo"),
                  input.input(h.input)
                ),
          }),
          FileInput(h, {
            key: "folder",
            props: { directory: true },
            view: (input) =>
              input
                .root(h.div)
                .children(
                  input.trigger(h.button).children("Folder"),
                  input.input(h.input)
                ),
          })
        )
      )
    )
    expect(html).toContain('capture="environment"')
    expect(html).toMatch(/\swebkitdirectory[\s>=]/)
  })

  test("a disabled file input disables its trigger", async () => {
    const html = await renderToString(
      example((h) =>
        FileInput(h, {
          props: { disabled: true },
          view: (input) =>
            input
              .root(h.div)
              .children(
                input.trigger(h.button).children("Browse"),
                input.input(h.input)
              ),
        })
      )
    )
    expect(html).toContain("data-disabled")
    expect(html).toMatch(/<button[^>]*\sdisabled[\s>=]/)
  })

  test("a trigger in a field is the field's control", async () => {
    const html = await renderToString(
      example((h) =>
        Field(h, {
          view: (field) =>
            field.root(h.div).children(
              field.label(h.label).children("Avatar"),
              FileInput(h, {
                view: (input) =>
                  input
                    .root(h.div)
                    .children(
                      input.trigger(field.control(h.button)).children("Upload"),
                      input.input(h.input)
                    ),
              })
            ),
        })
      )
    )
    // Before hydration, a native label names it. After, the label and its own text do.
    const id = html.match(/<button[^>]*id="([^"]+)"/)?.[1]
    expect(html).toContain(`for="${id}"`)
  })

  test("the list renders an item per file, with one tab stop", async () => {
    const files = [new File(["x"], "a.png"), new File(["x"], "b.pdf")]
    const html = await renderToString(
      example((h) =>
        FileInput(h, {
          props: { multiple: true, defaultValue: files },
          view: (input) =>
            input.root(h.div).children(
              input.list(h.div).children(
                ...input.stateOf("list").value.map((file) => {
                  const item = { file, value: fileKey(file) }
                  return input
                    .item(h.div.key(item.value), item)
                    .children(
                      file.name,
                      input.itemRemove(h.button, item).children("×")
                    )
                })
              ),
              input.input(h.input)
            ),
        })
      )
    )
    expect(html).toContain('role="list"')
    expect(html.match(/role="listitem"/g)).toHaveLength(2)
    expect(html.match(/tabindex="0"/g)).toHaveLength(1)
    expect(html).toContain('aria-label="Remove b.pdf"')
  })
})
