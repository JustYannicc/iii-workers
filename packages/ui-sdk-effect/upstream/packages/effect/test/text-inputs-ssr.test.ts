import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { Button } from "../src/button"
import { Field, fieldControlId, FieldSet } from "../src/field"
import { Input, InputGroup } from "../src/input"
import { NumberInput } from "../src/number-input"
import { OTPInput } from "../src/otp-input"
import { PasswordInput } from "../src/password-input"
import { Separator } from "../src/separator"
import { Slider } from "../src/slider"
import { Textarea } from "../src/textarea"
import { renderToString } from "./helpers"

type H = Html.H<never>
type FieldParts = Parameters<
  NonNullable<Parameters<typeof Field>[1]["view"]>
>[0]

const page = (view: (h: H) => unknown) =>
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

// Opening tags, and an attribute of one.
const tags = (html: string) => html.match(/<[a-z][^>]*>/g) ?? []
const attribute = (tag: string | undefined, name: string) =>
  tag?.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]

// The ids a label or control reference points at that no element has. A
// control points at its field's description before one renders, so that one
// isn't checked.
const dangling = (html: string) => {
  const ids = new Set(tags(html).map((tag) => attribute(tag, "id")))
  return ["for", "aria-controls", "aria-labelledby"]
    .flatMap((name) =>
      tags(html).flatMap((tag) => attribute(tag, name)?.split(" ") ?? [])
    )
    .filter((id) => !ids.has(id))
}

// Runs with no DOM: any access to window or document during render throws.
// Matches allow a boolean attribute bare or as `name=""`.

describe("server rendering text fields and forms", () => {
  it("an input renders its default value and filled state", async () => {
    const html = await page((h) =>
      Input(h, {
        props: { defaultValue: "ada@example.com" },
        view: (input) =>
          input.root(h.input, { required: true }).attr("name", "email"),
      })
    )
    expect(typeof window).toBe("undefined")
    expect(html).toMatch(/<input[^>]*name="email"[^>]*value="ada@example.com"/)
    expect(html).toMatch(/\srequired(="")?[\s>]/)
    expect(html).toMatch(/\sdata-filled(="")?[\s>]/)
    expect(html).toContain('data-slot="input"')
  })

  it("a controlled input renders its value", async () => {
    const html = await page((h) =>
      Input(h, {
        props: { value: "grace" },
        view: (input) => input.root(h.input),
      })
    )
    expect(html).toMatch(/<input[^>]*value="grace"/)
  })

  it("a textarea renders its default value as its text", async () => {
    const html = await page((h) =>
      Textarea(h, {
        props: { defaultValue: "Hello", autoResize: true },
        view: (textarea) => textarea.root(h.textarea),
      })
    )
    expect(html).toMatch(
      /<textarea[^>]*\sdata-filled(="")?[^>]*>Hello<\/textarea>/
    )
  })

  it("an invalid field renders its error and marks its control", async () => {
    const html = await page((h) =>
      Field(h, {
        props: { name: "email", invalid: true },
        view: (field) =>
          field.root(h.div).children(
            field.label(h.label).children("Email"),
            Input(h, {
              view: (input) =>
                input.root(field.control(h.input)).attr("type", "email"),
            }),
            field.present("error")
              ? field.error(h.div).children("This email bounced.")
              : null
          ),
      })
    )
    expect(html).toContain("This email bounced.")
    expect(html).toContain('aria-invalid="true"')
    expect(html).not.toContain("data-valid")
  })

  it.each([
    [
      "NumberInput",
      (h: H, field: FieldParts) =>
        NumberInput(h, {
          props: { controlId: fieldControlId(field) },
          view: (number) =>
            number
              .root(h.div)
              .children(
                number.decrement(h.button),
                number.control(field.control(h.input)),
                number.increment(h.button)
              ),
        }),
    ],
    [
      "PasswordInput",
      (h: H, field: FieldParts) =>
        PasswordInput(h, {
          props: { controlId: fieldControlId(field) },
          view: (password) =>
            password
              .root(h.div)
              .children(
                password.control(field.control(h.input)),
                password.toggle(h.button)
              ),
        }),
    ],
    [
      "Slider",
      (h: H, field: FieldParts) =>
        Slider(h, {
          props: { thumbInputId: fieldControlId(field) },
          view: (slider) =>
            slider
              .root(h.div)
              .children(
                slider
                  .control(h.div)
                  .children(
                    slider
                      .track(h.div)
                      .children(
                        slider
                          .thumb(h.span)
                          .children(slider.thumbInput(field.control(h.input)))
                      )
                  ),
                slider.value(h.output).children(slider.stateOf("value").text)
              ),
        }),
    ],
  ])("a field ties its label to a %s's control", async (_name, control) => {
    const html = await page((h) =>
      Field(h, {
        view: (field) =>
          field
            .root(h.div)
            .children(
              field.label(h.label).children("Amount"),
              control(h, field)
            ),
      })
    )
    const label = attribute(
      tags(html).find((tag) => tag.includes('data-slot="field-label"')),
      "for"
    )
    expect(tags(html).find((tag) => attribute(tag, "id") === label)).toMatch(
      /^<input/
    )
    expect(dangling(html)).toEqual([])
  })

  // Fails: a range's group never hears of the field's label, which Solid puts
  // on the slider's root itself.
  it.fails(
    "a field's label points at a range slider's first input and names its group",
    async () => {
      const html = await page((h) =>
        Field(h, {
          view: (field) =>
            field.root(h.div).children(
              field.label(h.label).children("Price"),
              Slider(h, {
                props: {
                  defaultValue: [20, 80],
                  thumbInputId: fieldControlId(field),
                },
                view: (slider) =>
                  slider
                    .root(h.div)
                    .children(
                      slider
                        .control(h.div)
                        .children(
                          slider
                            .track(h.div)
                            .children(
                              ...[0, 1].map((index) =>
                                slider
                                  .thumb(h.span.key(String(index)), { index })
                                  .children(
                                    slider.thumbInput(
                                      index === 0
                                        ? field.control(h.input)
                                        : h.input,
                                      { index }
                                    )
                                  )
                              )
                            )
                        )
                    ),
              })
            ),
        })
      )
      const label = tags(html).find((tag) =>
        tag.includes('data-slot="field-label"')
      )
      const target = tags(html).find(
        (tag) => attribute(tag, "id") === attribute(label, "for")
      )
      expect(target).toMatch(/^<input[^>]*type="range"/)
      const group = tags(html).find((tag) => tag.includes('role="group"'))
      expect(attribute(group, "aria-labelledby")).toBe(attribute(label, "id"))
      expect(dangling(html)).toEqual([])
    }
  )

  it.each([
    [
      "FieldControl",
      (h: H, field: FieldParts) =>
        field.control(h.input, { describedBy: "hint" }),
    ],
    [
      "Input",
      (h: H, field: FieldParts) =>
        Input(h, {
          view: (input) =>
            input.root(field.control(h.input, { describedBy: "hint" })),
        }),
    ],
  ])(
    "a %s keeps its own description ahead of the field's",
    async (_name, control) => {
      const html = await page((h) =>
        Field(h, {
          view: (field) =>
            field
              .root(h.div)
              .children(
                control(h, field),
                field.description(h.p).children("We never share it.")
              ),
        })
      )
      const description = html.match(/<p[^>]*id="([^"]+)"/)![1]
      expect(html).toMatch(
        new RegExp(`<input[^>]*aria-describedby="hint ${description}"`)
      )
    }
  )

  it("a disabled field set renders a native disabled fieldset", async () => {
    const html = await page((h) =>
      FieldSet(h, {
        props: { disabled: true },
        view: (set) =>
          set
            .set(h.fieldset)
            .children(
              set.legend(h.legend).children("Contact"),
              Input(h, { view: (input) => input.root(h.input) })
            ),
      })
    )
    expect(html).toMatch(/<fieldset[^>]*\sdisabled(="")?[\s>]/)
    expect(html).toMatch(/<fieldset[^>]*\sdata-disabled(="")?[\s>]/)
    expect(html).toMatch(/<legend[^>]*>Contact<\/legend>/)
  })

  it("a clear button renders nothing until it binds", async () => {
    const html = await page((h) =>
      InputGroup(h, {
        view: (group) =>
          group.group(h.div).children(
            Input(h, {
              props: { defaultValue: "shoes" },
              view: (input) => input.root(h.input),
            }),
            group.present("clear")
              ? group.clear(h.button).children("Clear")
              : null
          ),
      })
    )
    expect(html).toContain('data-slot="input-group"')
    expect(html).not.toContain("Clear")
  })
})

describe("server rendering a password input", () => {
  const password = (defaultVisible?: boolean) =>
    page((h) =>
      PasswordInput(h, {
        props: { name: "password", required: true, defaultVisible },
        view: (password) =>
          password
            .root(h.div)
            .children(
              password.control(h.input).attr("aria-label", "Password"),
              password.toggle(h.button).attr("aria-label", "Show password")
            ),
      })
    )

  it("the server renders a password field with its form attributes and a toggle button", async () => {
    const html = await password()
    expect(html).toContain('type="password"')
    expect(html).toContain('name="password"')
    expect(html).toContain('autocomplete="current-password"')
    expect(html).toContain('spellcheck="false"')
    expect(html).toMatch(/<button[^>]*type="button"[^>]*aria-pressed="false"/)
  })

  it("a password shown from the start renders as a text field", async () => {
    const html = await password(true)
    expect(html).toContain('type="text"')
    expect(html).toContain('aria-pressed="true"')
  })
})

describe("server rendering a number input and an OTP input", () => {
  it("a number input renders its formatted text and a hidden input that submits the number", async () => {
    const html = await page((h) =>
      NumberInput(h, {
        props: {
          name: "amount",
          defaultValue: 1234.5,
          locale: "en-US",
          format: { style: "currency", currency: "USD" },
        },
        view: (number) =>
          number
            .root(h.div)
            .children(
              number
                .group(h.div)
                .children(
                  number.decrement(h.button).attr("aria-label", "Decrease"),
                  number.control(h.input),
                  number.increment(h.button).attr("aria-label", "Increase")
                ),
              number.hiddenInput(h.input)
            ),
      })
    )
    expect(html).toMatch(/<input[^>]*type="text"[^>]*value="\$1,234.50"/)
    expect(html).toMatch(
      /<input[^>]*type="hidden"[^>]*name="amount"[^>]*value="1234.5"/
    )
    expect(html).toContain('role="group"')
  })

  it("an OTP input renders its code in the input and its slots", async () => {
    const html = await page((h) =>
      OTPInput(h, {
        props: { name: "code", maxLength: 4, defaultValue: "12" },
        view: (otp) =>
          otp
            .root(h.div)
            .children(
              otp
                .group(h.div)
                .children(
                  ...[0, 1, 2, 3].map((index) =>
                    otp
                      .slot(h.div.key(String(index)), { index })
                      .children(otp.stateOf("slot", { index }).char)
                  )
                ),
              otp.control(h.input).attr("aria-label", "Code")
            ),
      })
    )
    const [input] = html.match(/<input[^>]*>/g)!
    for (const attribute of ['name="code"', 'value="12"', 'maxlength="4"']) {
      expect(input).toContain(attribute)
    }
    expect(html).toMatch(/data-slot="otp-input-slot"[^>]*>1</)
  })
})

describe("server rendering buttons and separators", () => {
  it("a button renders as a native button that doesn't submit by default", async () => {
    expect(
      await page((h) =>
        Button(h, { view: (button) => button.root(h.button).children("Save") })
      )
    ).toMatch(/<button[^>]*type="button"/)
    expect(
      await page((h) =>
        Button(h, {
          props: { type: "submit" },
          view: (button) => button.root(h.button).children("Save"),
        })
      )
    ).toMatch(/type="submit"/)
  })

  it("a separator renders its role and orientation", async () => {
    expect(
      await page((h) =>
        Separator(h, {
          props: { orientation: "vertical" },
          view: (separator) => separator.root(h.div),
        })
      )
    ).toMatch(/role="separator"[^>]*aria-orientation="vertical"/)
    expect(
      await page((h) =>
        Separator(h, {
          props: { decorative: true },
          view: (separator) => separator.root(h.div),
        })
      )
    ).toContain('role="none"')
  })
})
