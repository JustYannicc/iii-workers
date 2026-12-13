import type { Part, Primitive, PrimitiveInstance } from "@ui-sdk/core"
import { applyAttrs, attrs as partAttrs } from "@ui-sdk/core/renderer"
import { BrowserHost, Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, test } from "vitest"
import { createParts } from "../src/create-parts"
import { tick } from "./helpers"

// Every slot of every core primitive, rendered through the adapter's parts,
// leaves the element as core's `applyAttrs` would: booleans, `hidden`, styles,
// and inputs' `checked` and `value`, for every component at once.

const coreSrc = path.join(import.meta.dirname, "../../core/src")

// The primitives, found by what each core module exports.
const modules = import.meta.glob("../../core/src/**/*.ts", {
  eager: true,
}) as Record<string, Record<string, unknown>>
const primitives = Object.entries(modules).flatMap(([file, module]) =>
  Object.entries(module)
    .filter(
      ([, value]) =>
        typeof value === "function" && isPrimitive(value as Primitive)
    )
    .map(([name, value]) => ({
      name: `${path.basename(file, ".ts")}.${name}`,
      create: value as Primitive,
    }))
)

// Whether a core export is what `definePrimitive` returns: a factory that
// carries its options' schema, so no other export runs by mistake.
function isPrimitive(candidate: Primitive) {
  return (
    candidate.length === 1 &&
    typeof (candidate as { options?: unknown }).options === "object"
  )
}

// Slot names, read from every `name: slot(` in the core, since instances
// don't list theirs. A slot a primitive lacks throws on `attrs`, and is skipped.
const slotNames = [
  ...new Set(
    readdirSync(coreSrc, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) =>
        [
          ...readFileSync(path.join(coreSrc, file), "utf8").matchAll(
            /^\s+("?)([\w-]+)\1\s*:\s*slot[<(]/gm
          ),
        ].map((match) => match[2]!)
      )
  ),
]

// States worth sampling: options every primitive ignores when they're not its own.
const states: Record<string, unknown>[] = [
  {},
  { disabled: true, readOnly: true },
  {
    defaultOpen: true,
    defaultChecked: true,
    defaultValue: "a",
    defaultPressed: true,
    required: true,
    invalid: true,
  },
]

// Props a keyed slot may need.
const slotProps: Record<string, unknown>[] = [
  {},
  { id: "a", value: "a", item: "a" },
]

// A style's declarations as the browser reads them, since a style written
// whole and one written declaration by declaration serialize apart.
function declarations(text: string | null) {
  const style = document.createElement("div").style
  style.cssText = text ?? ""
  const read = [...Array(style.length).keys()].map((index) => {
    const name = style.item(index)
    return `${name}:${style.getPropertyValue(name).replace(/\s+/g, "")}`
  })
  return read.length ? read.sort() : undefined
}

// What a slot's element shows: its attributes, its style, plus the live
// checkedness and value of an input, which the DOM keeps as properties.
function shown(el: HTMLElement) {
  // happy-dom sanitizes a value, like a range's, only as it's set, where a
  // browser does from the attribute too.
  if (el instanceof HTMLInputElement) {
    el.value = el.value
  }
  const attrs = Object.fromEntries(
    [...el.attributes]
      .filter(
        ({ name }) => name !== "checked" && name !== "value" && name !== "style"
      )
      .map(({ name, value }) => [name, value])
      .sort(([a], [b]) => a!.localeCompare(b!))
  )
  const style = declarations(el.getAttribute("style"))
  return {
    ...attrs,
    style,
    ...(el instanceof HTMLInputElement
      ? { checked: el.checked, value: el.value }
      : {}),
  }
}

const tagFor = (attrs: Record<string, unknown>) =>
  typeof attrs.type === "string" && attrs.type !== "button" ? "input" : "div"

const camel = (name: string) =>
  name.replace(/-(\w)/g, (_, char: string) => char.toUpperCase())

type Sample = { slot: string; props: Record<string, unknown>; tag: string }

// The slots and props a primitive's instance renders, with the tag for each.
function samplesOf(instance: PrimitiveInstance) {
  const samples: Sample[] = []
  for (const slot of slotNames) {
    for (const props of slotProps) {
      try {
        const attrs = partAttrs(instance.part(slot, props as never))
        samples.push({ slot, props, tag: tagFor(attrs) })
      } catch {
        continue
      }
    }
  }
  return samples
}

// Renders each sample as a part of `create`'s component, in a container
// outside the document, so no part binds: this checks how the parts write
// their attributes alone, and what core writes when it binds needs browser APIs.
function renderSamples(
  create: Primitive,
  options: Record<string, unknown>,
  samples: Sample[]
) {
  const tags = Object.fromEntries(samples.map(({ slot }) => [slot, "div"]))
  const Parts = createParts(create, tags as never)
  // The part each sample rendered, which the adapter makes with props of its own.
  const rendered: Part[] = []
  const App = Html.component({
    name: "App",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      Parts(h, {
        props: options as never,
        view: (parts) => {
          const instance = parts.instance as PrimitiveInstance
          const own = instance.part.bind(instance)
          let last: Part | undefined
          instance.part = ((slot: string, props: never) =>
            (last = own(slot, props))) as typeof instance.part
          const nodes = samples.map(({ slot, props, tag }, index) => {
            const part = (parts as unknown as Record<string, Function>)[
              camel(slot)
            ]!
            const node = part((h as never)[tag], { ...props })
            rendered[index] = last!
            return h.div.key(String(index)).children(node)
          })
          instance.part = own
          return h.div.children(...nodes)
        },
      }),
  })
  const host = document.createElement("div")
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* BrowserHost.mountEffect(App as never, {}, host)
        yield* tick
        return samples.map((sample, index) => {
          const part = rendered[index]!
          const expected = document.createElement(sample.tag)
          applyAttrs(expected, partAttrs(part, part.props))
          const wrapper = host.firstElementChild!.children[index]!
          return {
            sample,
            actual: shown(wrapper.firstElementChild as HTMLElement),
            expected: shown(expected),
          }
        })
      })
    )
  )
}

describe("attribute parity with applyAttrs", () => {
  test("finds the core's primitives and slots", () => {
    expect(primitives.length).toBeGreaterThan(30)
    expect(slotNames.length).toBeGreaterThan(60)
  })

  for (const { name, create } of primitives) {
    test(`${name} renders every slot as core writes it`, async () => {
      let sampled = 0
      for (const options of states) {
        let probe: PrimitiveInstance
        // A sampled option a primitive can't take, like a string value for a token input.
        try {
          probe = create({ id: "t", ...options }) as PrimitiveInstance
        } catch {
          continue
        }
        const samples = samplesOf(probe)
        probe.destroy()
        if (samples.length === 0) {
          continue
        }
        for (const { sample, actual, expected } of await renderSamples(
          create,
          options,
          samples
        )) {
          sampled++
          expect(
            actual,
            `${sample.slot} ${JSON.stringify(sample.props)} with ${JSON.stringify(options)}`
          ).toEqual(expected)
        }
      }
      expect(sampled).toBeGreaterThan(0)
    })
  }
})
