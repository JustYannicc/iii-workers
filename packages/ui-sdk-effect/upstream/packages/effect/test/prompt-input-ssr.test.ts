import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { contents } from "../src/primitive"
import {
  type TokenInputRenderToken,
  TokenInputTokens,
  TokenInput,
} from "../src/token-input"
import { TriggerMenu } from "../src/trigger-menu"
import { renderToString } from "./helpers"

const page = (view: (h: Html.H<never>) => unknown) =>
  Html.component({
    name: "Page",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: view as never,
  })

const value = ["Explain ", { type: "file", value: "src/a.ts", label: "a.ts" }]

const prompt = () =>
  renderToString(
    page((h) =>
      TokenInput(h, {
        props: { defaultValue: value, name: "prompt" },
        view: (input) =>
          contents(h).children(
            input
              .editor(h.div, { placeholder: "Ask anything" })
              .attr("aria-label", "Prompt"),
            TriggerMenu(h, {
              props: {
                triggers: [{ char: "@", items: [] }],
                editor: input.api.editor,
              },
              view: (menu) =>
                contents(h).children(
                  menu.present("content")
                    ? menu.content(h.div).children(menu.list(h.div))
                    : null
                ),
            }),
            input.state.name ? input.formInput(h.textarea) : null
          ),
      })
    )
  )

// Runs with no DOM: any access to window or document during render throws.
describe("server rendering a prompt input", () => {
  it("a token input renders its value as text and token hosts", async () => {
    const html = await prompt()
    expect(typeof window).toBe("undefined")
    expect(html).toContain('role="textbox"')
    expect(html).toContain('contenteditable="true"')
    expect(html).toContain('aria-placeholder="Ask anything"')
    expect(html).toMatch(/Explain ​<span[^>]*data-token-type="file"/)
    expect(html).toMatch(/<textarea[^>]*name="prompt"/)
    // The list isn't in the page while closed.
    expect(html).not.toContain('role="listbox"')
  })

  it("a token input renders its codec text for the form", async () => {
    expect(await prompt()).toMatch(
      /<textarea[^>]*name="prompt"[^>]*>Explain \[@a\.ts\]\(file:src\/a\.ts\)<\/textarea>/
    )
  })

  it("custom tokens render their label on the server, and nothing into the hosts, which the client owns", async () => {
    const renderToken: TokenInputRenderToken = (h, token, { label }) =>
      token.token(h.span).children(label)
    const html = await renderToString(
      page((h) =>
        TokenInput(h, {
          props: { defaultValue: value },
          view: (input) =>
            input
              .editor(h.div)
              .attr("aria-label", "Prompt")
              .onMount(
                TokenInputTokens({ input: input.instance, render: renderToken })
              ),
        })
      )
    )
    expect(html).toMatch(/data-token-type="file"[^>]*><span>a\.ts<\/span>/)
    expect(html).not.toContain('data-slot="token-input-token"')
  })

  it("a trigger menu's textarea says it autocompletes from a list, and stays a textbox", async () => {
    const html = await renderToString(
      page((h) =>
        TriggerMenu(h, {
          props: { triggers: [{ char: "@", items: [] }] },
          view: (menu) => menu.input(h.textarea).attr("aria-label", "Message"),
        })
      )
    )
    expect(html).toMatch(
      /<textarea[^>]*aria-autocomplete="list"[^>]*aria-haspopup="listbox"/
    )
    expect(html).not.toContain("aria-expanded")
  })
})
