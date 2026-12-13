import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import { Checkbox, CheckboxGroup } from "../src/checkbox"
import { Collapsible } from "../src/collapsible"
import { Field } from "../src/field"
import { Input } from "../src/input"
import {
  ConnectedPopover,
  createPopoverController,
  Popover,
} from "../src/popover"
import { contents } from "../src/primitive"
import { RadioGroup } from "../src/radio"
import { formInputs, Select, type SelectOptions } from "../src/select"
import { Switch } from "../src/switch"
import { renderToString } from "./helpers"

type H = Html.H<never>

const render = (view: (h: H) => View.Content<never, any>) =>
  renderToString(
    Html.component({
      name: "Example",
      model: Schema.Null,
      message: Schema.Never,
    }).make({ init: () => null, update: ($) => $.model, view })
  )

// Runs with no DOM: any access to window or document during render throws.
// Effect UI renders boolean attributes as `=""`, so matches allow for that.

describe("server rendering a collapsible", () => {
  const collapsible =
    (props: { defaultOpen?: boolean }, panel: Record<string, boolean> = {}) =>
    (h: H) =>
      Collapsible(h, {
        props,
        view: (c) =>
          c
            .root(h.div)
            .children(
              c.trigger(h.button).children("Details"),
              c.present("panel", panel)
                ? c.panel(h.div, panel).children("Panel")
                : null
            ),
      })

  test("renders an open panel with its content", async () => {
    const html = await render(collapsible({ defaultOpen: true }))
    expect(typeof window).toBe("undefined")
    expect(html).toMatch(/aria-expanded="true"[^>]*data-open[^>]*>Details/)
    expect(html).toContain("Panel")
    expect(html).not.toMatch(/<div[^>]*hidden[^>]*>Panel/)
  })

  test("leaves a closed panel out, or renders it hidden when kept", async () => {
    const closed = await render(collapsible({}))
    expect(closed).not.toContain("Panel")
    const kept = await render(collapsible({}, { keepMounted: true }))
    expect(kept).toMatch(/<div[^>]*\shidden[\s>=][^>]*>Panel/)
  })

  test("renders a findable panel as hidden until found", async () => {
    const html = await render(collapsible({}, { hiddenUntilFound: true }))
    expect(html).toMatch(/<div[^>]*hidden="until-found"[^>]*>Panel/)
  })
})

describe("server rendering form controls", () => {
  const inputs = (html: string) => html.match(/<input[^>]*>/g) ?? []

  test("a checkbox renders a hidden native input that submits before hydration", async () => {
    const html = await render((h) =>
      Checkbox(h, {
        props: {
          name: "terms",
          value: "yes",
          defaultChecked: true,
          required: true,
        },
        view: (checkbox) =>
          h.div.children(
            checkbox
              .root(h.button)
              .children(
                checkbox.present("indicator")
                  ? checkbox.indicator(h.span)
                  : null
              ),
            checkbox.input(h.input)
          ),
      })
    )
    expect(html).toContain('role="checkbox"')
    expect(html).toContain('aria-checked="true"')
    const [input] = inputs(html)
    for (const attribute of [
      'type="checkbox"',
      'name="terms"',
      'value="yes"',
      " checked",
      " required",
    ]) {
      expect(input).toContain(attribute)
    }
    expect(html).toContain('data-slot="checkbox-indicator"')
  })

  test("a switch renders its role and hidden input", async () => {
    const html = await render((h) =>
      Switch(h, {
        props: { name: "wifi", defaultChecked: true },
        view: (control) =>
          h.div.children(
            control.root(h.button).children(control.thumb(h.span)),
            control.input(h.input)
          ),
      })
    )
    expect(html).toContain('role="switch"')
    expect(html).toMatch(/<input[^>]*name="wifi"[^>]*checked/)
  })

  test("a radio group renders one tab stop and a named radio per item", async () => {
    const radios = [
      { value: "free", disabled: true },
      { value: "pro" },
      { value: "team" },
    ]
    const html = await render((h) =>
      RadioGroup(h, {
        props: { name: "plan", required: true },
        view: (group) =>
          group
            .group(h.div)
            .children(
              ...radios.map((radio) =>
                h.span
                  .key(radio.value)
                  .children(
                    group.root(h.button, radio),
                    group.input(h.input, radio)
                  )
              )
            ),
      })
    )
    expect(html.match(/tabindex="0"/g)).toHaveLength(1)
    expect(html.match(/type="radio"[^>]*name="plan"/g)).toHaveLength(3)
  })

  test("a checkbox group names its checkboxes and checks its default values", async () => {
    const html = await render((h) =>
      CheckboxGroup(h, {
        props: {
          name: "toppings",
          defaultValue: ["cheese"],
          allValues: ["cheese", "olives"],
        },
        view: (group) =>
          contents(h).children(
            group.group(h.div).children(
              ...[
                { parent: true },
                { value: "cheese" },
                { value: "olives" },
              ].map((props, index) =>
                Checkbox(h, {
                  key: String(index),
                  props: { ...props, group: () => group.api },
                  view: (checkbox) =>
                    h.span.children(
                      checkbox.root(h.button),
                      checkbox.input(h.input)
                    ),
                })
              )
            ),
            group.groupInput(h.input)
          ),
      })
    )
    expect(html).toContain('aria-checked="mixed"')
    const cheese = inputs(html).find((input) =>
      input.includes('value="cheese"')
    )!
    expect(cheese).toContain('name="toppings"')
    expect(cheese).toMatch(/\schecked[\s>=]/)
    expect(html.match(/name="toppings"/g)).toHaveLength(2)
  })

  // No context hands the field's `disabled` to the checkbox, so it's passed.
  // The field's `control` part writes the field's `name` on the checkbox's
  // button, where Solid leaves it off a checkbox in a group, so this fails.
  test("a checkbox in a field of its own inside a group takes that field", async () => {
    const html = await render((h) =>
      Field(h, {
        key: "outer",
        view: (outer) =>
          outer.root(h.div).children(
            outer.label(h.label).children("Cities"),
            CheckboxGroup(h, {
              view: (group) =>
                group.group(outer.control(h.div)).children(
                  Field(h, {
                    key: "inner",
                    props: { disabled: true, name: "tokyo-field" },
                    view: (inner) =>
                      inner.root(h.div).children(
                        Checkbox(h, {
                          props: {
                            value: "tokyo",
                            disabled: true,
                            group: () => group.api,
                          },
                          view: (checkbox) =>
                            checkbox.root(inner.control(h.button)),
                        }),
                        inner.label(h.label).children("Tokyo")
                      ),
                  })
                ),
            })
          ),
      })
    )
    const [button] = html.match(/<button[^>]*>/)!
    const [, id] = button.match(/ id="([^"]+)"/)!
    expect(html).toContain(`for="${id}"`)
    expect(button).toContain('aria-disabled="true"')
    expect(button).not.toContain("tabindex")
    expect(html).toMatch(/<div[^>]*role="group"[^>]*aria-labelledby=/)
    expect(html).not.toContain('name="tokyo-field"')
  })

  test("a field ties its label to the control", async () => {
    const html = await render((h) =>
      Field(h, {
        view: (field) =>
          field
            .root(h.div)
            .children(
              field.label(h.label).children("Email"),
              field.control(h.input).attrs({ type: "email", required: "" }),
              field.description(h.p).children("We never share it."),
              field.present("error") ? field.error(h.div) : null
            ),
      })
    )
    const [, id] = html.match(/<input[^>]*id="([^"]+)"/)!
    expect(html).toContain(`for="${id}"`)
    expect(html).not.toContain('data-slot="field-error"')
  })

  // Each error takes an id the adapter makes for it, while the control names
  // the field's default error id, so none of these is described.
  for (const matches of [
    [true],
    ["valueMissing", true],
    [true, true],
    [undefined, true],
  ] as const) {
    test(`errors shown on a server keep their own ids, and the first is described (${JSON.stringify(matches)})`, async () => {
      const html = await render((h) =>
        Field(h, {
          props: { invalid: true },
          view: (field) =>
            field.root(h.div).children(
              field.label(h.label).children("Handle"),
              field.control(h.input),
              ...matches.map((match, index) => {
                const props = { match, value: String(index) }
                return field.present("error", props)
                  ? field
                      .error(h.div.key(String(index)), props)
                      .children(`Error ${index}`)
                  : null
              })
            ),
        })
      )
      const { errors: ids, described } = errorIds(html)
      expect(new Set(ids).size).toBe(ids.length)
      expect(described).toContain(ids[0])
    })
  }
})

// Opening tags, and an attribute of one.
const tags = (html: string) => html.match(/<[a-z][^>]*>/g) ?? []
const attribute = (tag: string | undefined, name: string) =>
  tag?.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]

// Before hydration, the parts register nothing, so the server's HTML has to
// carry the relationships the hydrated page has, wherever the parts render.
describe.each(["before", "after"])(
  "server rendering a field with its description %s the control",
  (order) => {
    test.each(["input", "select"])(
      "its label names the %s and its description describes it",
      async (kind) => {
        const html = await render((h) =>
          Field(h, {
            view: (field) => {
              const description = field
                .description(h.p.key("description"))
                .children("Pick one.")
              return field.root(h.div).children(
                field.label(h.label).children("Fruit"),
                order === "before" ? description : null,
                kind === "input"
                  ? Input(h, {
                      key: "control",
                      view: (input) => input.root(field.control(h.input)),
                    })
                  : Select(h, {
                      key: "control",
                      // Outside the trigger, so the field's id wins.
                      view: (select) =>
                        field
                          .control(select.trigger(h.button))
                          .children(select.value(h.span)),
                    }),
                order === "after" ? description : null
              )
            },
          })
        )
        const label = tags(html).find((tag) => tag.startsWith("<label"))
        const element = tags(html).find(
          (tag) => attribute(tag, "id") === attribute(label, "for")
        )
        expect(element).toMatch(
          kind === "input" ? /^<input/ : /^<button[^>]*role="combobox"/
        )
        expect(attribute(element, "aria-labelledby")).toBe(
          attribute(label, "id")
        )
        const text = tags(html).find((tag) =>
          tag.includes('data-slot="field-description"')
        )
        expect(attribute(element, "aria-describedby")).toBe(
          attribute(text, "id")
        )
      }
    )
  }
)

describe("server rendering a popover", () => {
  const popover = (open: boolean) => (h: H) =>
    Popover(h, {
      props: { defaultOpen: open },
      view: (p) => {
        const keys = { shortcut: "mod+i" }
        return contents(h).children(
          p
            .trigger(h.button, keys)
            .children(
              "Profile ",
              p
                .shortcut(h.span, keys)
                .children(p.stateOf("shortcut", keys).text)
            ),
          p.present("content")
            ? p
                .content(h.div)
                .children(
                  p.arrow(h.div),
                  p.title(h.h2).children("Edit profile"),
                  p
                    .description(h.p)
                    .children("Your name appears on your posts."),
                  p.close(h.button).children("Close")
                )
            : null
        )
      },
    })

  test("a closed popover renders its trigger only", async () => {
    const html = await render(popover(false))
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('role="dialog"')
  })

  test("an open popover renders its content in place", async () => {
    const html = await render(popover(true))
    expect(html).toContain('role="dialog"')
    // Added on the client, so the browser doesn't hide the content until then.
    expect(html).not.toContain("popover=")
    expect(html).toContain("<h2")
  })

  test("the shortcut renders the same on the server and the first client render", async () => {
    const html = await render(popover(false))
    // Neutral names until the client knows its platform, so hydration never mismatches.
    expect(html).toContain('aria-keyshortcuts="Control+I"')
    expect(html).toMatch(/<span[^>]*aria-hidden="true"[^>]*>⁦Ctrl\+I⁩<\/span>/)
  })

  test("a shortcut renders inside a trigger connected through a controller", async () => {
    const share = createPopoverController()
    const html = await render((h) =>
      h.div.children(
        ConnectedPopover(h, {
          key: "trigger",
          props: { controller: share },
          view: (remote) => remote.trigger(h.button).children("Share"),
        }),
        Popover(h, {
          key: "popover",
          props: { controller: share },
          view: (p) =>
            p.present("content")
              ? p.content(h.div).children(p.title(h.h2).children("Share"))
              : contents(h),
        })
      )
    )
    expect(html).toContain("Share")
  })
})

describe("server rendering a select", () => {
  const plans = [
    { value: "basic", label: "Basic" },
    { value: "pro", label: "Pro" },
  ]
  const select =
    (props: SelectOptions, items: typeof plans = []) =>
    (h: H) =>
      Select(h, {
        props,
        view: (s) =>
          contents(h).children(
            s.label(h.label).children("Plan"),
            s
              .trigger(h.button)
              .children(
                s
                  .value(h.span)
                  .children(s.stateOf("value").label || props.placeholder)
              ),
            s.present("content")
              ? s
                  .content(h.div)
                  .children(
                    ...items.map((item) =>
                      s.item(h.div.key(item.value), item).children(item.label)
                    )
                  )
              : null,
            ...formInputs(h, s)
          ),
      })

  test("a data select renders its label, its value's label and a hidden input that submits it", async () => {
    const html = await render(
      select({
        items: plans,
        name: "plan",
        defaultValue: "pro",
        placeholder: "Choose a plan",
      })
    )
    expect(html).toContain('role="combobox"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toMatch(/data-slot="select-value"[^>]*>Pro</)
    expect(html).toMatch(/<textarea[^>]*name="plan"[^>]*>pro<\/textarea>/)
    // The list isn't in the page while closed.
    expect(html).not.toContain('role="listbox"')
  })

  test("a select with nothing chosen shows the placeholder", async () => {
    const html = await render(
      select({
        items: plans,
        placeholder: "Choose a plan",
        required: true,
        name: "plan",
      })
    )
    expect(html).toContain("data-placeholder")
    expect(html).toContain("Choose a plan")
    expect(html).toMatch(/<textarea[^>]*required/)
  })

  test("several values render one hidden input each", async () => {
    const html = await render(
      select({
        items: plans,
        name: "plan",
        multiple: true,
        defaultValue: ["basic", "pro"],
      } as SelectOptions)
    )
    expect(html.match(/type="hidden"[^>]*name="plan"/g)).toHaveLength(2)
    expect(html).toContain("Basic, Pro")
  })

  test("composed items give the value its label through itemToLabel", async () => {
    const labels = new Map(plans.map((plan) => [plan.value, plan.label]))
    const html = await render(
      select(
        {
          name: "plan",
          defaultValue: "pro",
          itemToLabel: (value) => labels.get(value as string) ?? String(value),
        },
        plans
      )
    )
    expect(html).toMatch(/data-slot="select-value"[^>]*>Pro</)
  })

  test("composed items without itemToLabel show the value until the items mount", async () => {
    const html = await render(
      select({ name: "plan", defaultValue: "pro" }, plans)
    )
    expect(html).toMatch(/data-slot="select-value"[^>]*>pro</)
  })
})

// The ids of the field's errors and of what its control's description names.
const errorIds = (html: string) => ({
  errors: [...html.matchAll(/<[^>]*data-slot="field-error"[^>]*>/g)].map(
    ([tag]) => tag.match(/\sid="([^"]+)"/)![1]
  ),
  described: html.match(/<input[^>]*aria-describedby="([^"]+)"/)![1].split(" "),
})
