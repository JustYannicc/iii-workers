// Every option and slot prop follows a change after the first render, in
// Effect UI's own components, as in packages/core/test/after-mount.test.ts.

// happy-dom's observers never report, so the shared ones, which report a size once, stand in.
vi.hoisted(() => {
  delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver
})
import { Subscription } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { schemaOf } from "@ui-sdk/core/renderer"
import { Effect, Exit, Queue, Schema, Scope, Stream } from "effect"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { parseMarkup, type MarkupNode } from "../../core/src/testing/markup"
import { slotProps } from "../../core/src/testing/schema"
import {
  baseOptions,
  changesOf,
  idle,
  pageOf,
  tabStopProblem,
  title,
  withAttribute,
} from "../../core/test/after-mount"
import { cases, type Case } from "../../core/test/after-mount.cases"
import * as exported from "../src"
import { contents } from "../src/primitive"
import { formInputs } from "../src/form-inputs"
import { tick } from "./helpers"

type Primitive = Parameters<typeof schemaOf>[0]
type Parts = Record<string, any>

// Each component's tag for each slot, read from the `createParts` call that made it.
const src = path.join(import.meta.dirname, "../src")
const tagsOf = new Map<string, Record<string, string>>()
for (const file of readdirSync(src)) {
  const text = readFileSync(path.join(src, file), "utf8")
  const shared = /const tags = (\{[\s\S]*?\})/.exec(text)?.[1]
  for (const found of text.matchAll(
    /const (\w+) = (?:\/\* @__PURE__ \*\/ )?createParts\(\s*\w+,\s*(\{[\s\S]*?\}|tags)/g
  )) {
    const [, name, tags] = found
    const literal = tags === "tags" ? shared! : tags!
    // The tags of a feature's slots, which the component has `with` it.
    const call = text.slice(found.index, text.indexOf("\n)\n", found.index))
    const optional = /optional: (\{[\s\S]*?\})/.exec(call)?.[1] ?? ""
    tagsOf.set(
      name!,
      Object.fromEntries(
        [...`${literal}${optional}`.matchAll(/"?([\w-]+)"?:\s*"(\w+)"/g)].map(
          ([, slot, tag]) => [slot!, tag!]
        )
      )
    )
  }
}

const pascal = (name: string) =>
  name.replace(/(^|[-\s])(\w)/g, (_, __, char: string) => char.toUpperCase())
const camel = (name: string) =>
  name.replace(/-(\w)/g, (_, char: string) => char.toUpperCase())

// The component a case's primitive makes, by its export name.
const named: Record<string, string> = {
  Radio: "RadioGroup",
  Toast: "ToastRegion",
}
function componentOf(entry: Case) {
  const own = pascal((entry.primitive as { name?: string }).name ?? "")
  const name = named[own] ?? own.replace(/^Otp/, "OTP")
  const component = (exported as Record<string, unknown>)[name]
  if (typeof component !== "function" || !tagsOf.has(name)) {
    throw new Error(`The adapter has no component for ${entry.name}.`)
  }
  // Made with each feature its entry exports, like `selectSelectAll`, so
  // every slot's part is there.
  const prefix = name[0]!.toLowerCase() + name.slice(1)
  const features = Object.entries(exported)
    .filter(
      ([key, value]) =>
        key.startsWith(prefix) &&
        typeof value === "object" &&
        value !== null &&
        "slots" in value
    )
    .map(([, value]) => value)
  const made = features.length
    ? (component as unknown as { with: (...f: unknown[]) => Function }).with(
        ...features
      )
    : component
  return { component: made as Function, tags: tagsOf.get(name)! }
}

type H = Html.H<{ readonly _tag: "Next" }>

// A calendar's grid, as its docs write it, since markup leaves its days out.
function grid(h: H, parts: Parts, props: Record<string, unknown>) {
  const offset = (props.offset as number | undefined) ?? 0
  const id = String(offset)
  const own = { ...props, offset, id }
  const state = parts.stateOf("grid", own)
  return parts.grid(h.table.key(`grid-${id}`), own).children(
    h.thead.children(
      parts.weekdays(h.tr, { id }).children(
        ...state.weekdays.map((_: unknown, index: number) => {
          const weekday = { index, id: `${id}-${index}` }
          return parts
            .weekday(h.th.key(String(index)), weekday)
            .children(parts.stateOf("weekday", weekday).label)
        })
      )
    ),
    h.tbody.children(
      ...state.weeks.map(
        (week: { date: string; hidden?: boolean }[], index: number) =>
          parts
            .week(h.tr.key(week[0]!.date), { id: `${id}-${index}` })
            .children(
              ...week.map((cell) => {
                if (cell.hidden) {
                  return h.td.key(cell.date)
                }
                const day = { value: cell.date, offset }
                return parts
                  .day(h.td.key(cell.date), day)
                  .children(parts.stateOf("day", day).label)
              })
            )
      )
    )
  )
}

// The markup as the component's parts: each slot's element, given its
// props and, from the parts around it, the props it takes from them.
function view(
  h: H,
  parts: Parts,
  schema: ReturnType<typeof schemaOf>,
  tags: Record<string, string>,
  nodes: (MarkupNode | string)[],
  around: Record<string, Record<string, unknown>>
): unknown[] {
  return nodes.map((node, index) => {
    if (typeof node === "string") {
      return node
    }
    const children = (inside: typeof around) =>
      view(h, parts, schema, tags, node.children, inside)
    if (!(node.tag === "root" || node.tag in schema.slots)) {
      return (h as any)[node.tag]
        .key(`${node.tag}-${index}`)
        .attrs(Object.fromEntries(node.attributes))
        .children(...children(around))
    }
    const { props, extra, as } = slotProps(
      schema.slots[node.tag] ?? {},
      node.attributes,
      around,
      () => undefined as never
    )
    for (const prop in props) {
      if (props[prop] === undefined || props[prop] === "") {
        delete props[prop]
      }
    }
    if (node.tag === "form-input" && parts.valueInput) {
      return contents(h as never)
        .key(`${node.tag}-${index}`)
        .children(...formInputs(h, parts as never))
    }
    if (node.tag === "grid") {
      return grid(h, parts, props)
    }
    if (!parts.present(node.tag, props)) {
      return null
    }
    const tag = as ?? tags[node.tag] ?? "div"
    const element = parts[camel(node.tag)](
      (h as any)[tag].key(`${node.tag}-${index}`),
      props
    ).attrs(Object.fromEntries(extra))
    const inside = { ...around, [node.tag]: props }
    // Markup leaves a heading's text, like a grid's days, to the part.
    const content =
      node.tag === "heading" && node.children.length === 0
        ? [parts.stateOf("heading").label]
        : children(inside)
    return element.children(...content)
  })
}

// Moves the shown app to its next tree, while it's in the page.
let next: (() => void) | undefined
const advancing = Subscription.make(
  "advance",
  Stream.callback<{ readonly _tag: "Next" }>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        next = () => Queue.offerUnsafe(queue, { _tag: "Next" as const })
      }),
      () => Effect.sync(() => (next = undefined))
    )
  )
)

type Tree = { markup: string; options: Record<string, unknown> }

function app(entry: Case, trees: Tree[]) {
  const { component, tags } = componentOf(entry)
  const schema = schemaOf(entry.primitive as Primitive)
  const parsed = trees.map((tree) => parseMarkup(tree.markup))
  return Html.component({
    name: "App",
    model: Schema.Number,
    message: Schema.TaggedUnion({ Next: {} }),
  }).make({
    init: () => 0,
    update: ($) => $.set(Math.min($.model + 1, trees.length - 1)),
    subscriptions: () => [advancing],
    view: (h, shown) =>
      component(h, {
        props: trees[shown]!.options,
        view: (parts: Parts) =>
          contents(h as never).children(
            ...(view(
              h as H,
              parts,
              schema,
              tags,
              parsed[shown]!,
              {}
            ) as never[])
          ),
      }),
  })
}

let scope: Scope.Closeable | undefined
let container: HTMLElement | undefined

// A style as the browser serializes it, since one a render wrote whole and one
// written declaration by declaration read apart.
function serializeStyles() {
  for (const el of document.body.querySelectorAll<HTMLElement>("[style]")) {
    el.setAttribute("style", el.style.cssText)
  }
}

async function settle() {
  await Effect.runPromise(tick)
  await idle()
  await Effect.runPromise(tick)
  await idle()
}

// Renders the first tree, then each next one in its place.
async function show(entry: Case, trees: Tree[]) {
  container = document.body.appendChild(document.createElement("div"))
  scope = Effect.runSync(Scope.make())
  await Effect.runPromise(
    (
      BrowserHost.mountEffect(
        app(entry, trees) as never,
        {},
        container
      ) as Effect.Effect<unknown, never, Scope.Scope>
    ).pipe(Scope.provide(scope))
  )
  await settle()
  for (let index = 1; index < trees.length; index++) {
    next!()
    await settle()
  }
}

async function release() {
  if (scope) {
    await Effect.runPromise(Scope.close(scope, Exit.void))
  }
  scope = undefined
  container = undefined
  document.body.replaceChildren()
}

afterEach(release)

// Changes left out here beside the case's own skips, with why.
const skips: Record<string, string> = {
  'drawer > driver: "pointer" to "scroll-snap"':
    "Core's snap markers made after the drawer opened aren't inert. Unresolved.",
}

for (const entry of cases) {
  describe(entry.name, () => {
    const { changes } = changesOf(entry)
    for (const change of changes) {
      const key = `${entry.name} > ${title(change)}`
      const run =
        title(change) in (entry.skip ?? {}) || key in skips ? test.skip : test
      run(title(change), async () => {
        const base = baseOptions(entry, change)
        const tree = (value: unknown): Tree => ({
          markup:
            change.kind === "prop"
              ? withAttribute(entry.markup, change, value)
              : entry.markup,
          options:
            change.kind === "option" ? { ...base, [change.key]: value } : base,
        })
        await show(entry, [tree(change.to)])
        serializeStyles()
        const expected = pageOf(container!, entry.history)
        const freshProblem = tabStopProblem({ root: document.body })
        await release()

        await show(entry, [tree(change.from), tree(change.to)])
        serializeStyles()
        expect(pageOf(container!, entry.history)).toEqual(expected)
        if (entry.history?.includes("stop") && !freshProblem) {
          expect(tabStopProblem({ root: document.body })).toBeUndefined()
        }
      })
    }
  })
}
