// @vitest-environment jsdom
// A findable virtual list rendered by Effect UI, binding its text with mounts.
import { Component, Mount } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { createVirtualizer } from "@ui-sdk/core"
import { Effect, Queue, Schema, Stream } from "effect"
import { afterEach, beforeAll, expect, it, vi } from "vitest"

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {}
  Object.defineProperty(HTMLElement.prototype, "onbeforematch", {
    value: null,
    writable: true,
    configurable: true,
  })
})

let disconnect: (() => void) | undefined
afterEach(() => {
  disconnect?.()
  document.body.replaceChildren()
})

// jsdom has no layout or find in page: a scroller of a fixed size whose scroll position can be set.
function scroller(height: number, contentHeight: () => number) {
  const el = document.createElement("div")
  let top = 0
  Object.defineProperties(el, {
    clientHeight: { get: () => height },
    clientWidth: { get: () => 300 },
    scrollHeight: { get: () => Math.max(height, contentHeight()) },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(
          0,
          Math.min(value, Math.max(0, contentHeight() - height))
        )
      },
    },
  })
  el.scrollTo = ((options: ScrollToOptions) => {
    el.scrollTop = options.top ?? top
  }) as typeof el.scrollTo
  document.body.append(el)
  return el
}

const pieces = (index: number) => [
  `Row ${index}`,
  index % 100 === 0 ? "needle" : "plain",
]

// Every row's number in page order, as find in page walks the text.
function order(el: Element) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const found: number[] = []
  while (walker.nextNode()) {
    const match = /^Row (\d+)$/.exec(walker.currentNode.textContent ?? "")
    if (match) {
      found.push(Number(match[1]))
    }
  }
  return found
}

const all = Array.from({ length: 1000 }, (_, index) => index)
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const row = (el: Element, index: number) =>
  el.querySelector(`[data-index="${index}"]`)

type Virtual = ReturnType<typeof createVirtualizer>

// A row's piece of text, bound while its span is in the page.
const Findable = Mount.make(
  "Findable",
  {
    args: { virtual: Schema.Any, index: Schema.Number, part: Schema.Number },
  },
  (span: HTMLElement, { virtual, index, part }) =>
    Effect.acquireRelease(
      Effect.sync(() => (virtual as Virtual).findableText(index, span, part)),
      (release) => Effect.sync(release)
    ).pipe(Effect.andThen(Effect.never), Effect.as(Component.noop))
)

// Sends the virtualizer's rows whenever they change.
const Follow = Mount.makeStream(
  "Follow",
  { args: { virtual: Schema.Any } },
  (_node, { virtual }) =>
    Stream.callback<{ readonly _tag: "Moved" }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          (virtual as Virtual).subscribe(() =>
            Queue.offerUnsafe(queue, { _tag: "Moved" })
          )
        ),
        (stop) => Effect.sync(stop)
      )
    )
)

function setup() {
  const virtual = createVirtualizer({
    count: () => 1000,
    estimate: () => 20,
    overscan: 2,
    findable: pieces,
  })
  const el = scroller(100, () => virtual.size())
  const content = document.createElement("div")
  el.append(content)
  disconnect = virtual.connect(el, { findable: true })
  const Rows = Html.component({
    name: "Rows",
    model: Schema.Array(Schema.Number),
    message: Schema.TaggedUnion({ Moved: {} }),
  }).make({
    init: () => virtual.items().map((item) => item.index),
    update: () => virtual.items().map((item) => item.index),
    view: (h, indexes) =>
      h.div.onMount(Follow({ virtual })).children(
        ...indexes.map((index) =>
          h.div
            .key(String(index))
            .attr("data-index", String(index))
            .children(
              h.span.onMount(Findable({ virtual, index, part: 0 })),
              " ",
              h.span.onMount(Findable({ virtual, index, part: 1 }))
            )
        )
      ),
  })
  return { el, content, Rows }
}

const settle = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve))
)

it("rows bind their text, a match renders its row before the next frame, and rows that leave give their text back", async () => {
  const { el, content, Rows } = setup()
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* BrowserHost.mountEffect(Rows as never, {}, content)
        yield* Effect.promise(() => vi.dynamicImportSettled())
        yield* settle
        expect(
          [...row(el, 1)!.querySelectorAll("span")].map(
            (span) => span.textContent
          )
        ).toEqual(["Row 1", "plain"])
        expect(order(el)).toEqual(all)
        el.scrollTop = 8000
        el.dispatchEvent(new Event("scroll"))
        yield* settle
        expect(row(el, 1)).toBeNull()
        expect(order(el)).toEqual(all)
        const match = [
          ...el.querySelectorAll("[data-findable-layer] > div > div"),
        ].find((node) => node.textContent === "Row 500 needle")!
        const text = match.firstChild
        match.dispatchEvent(new Event("beforematch", { bubbles: true }))
        yield* settle
        expect(row(el, 500)).not.toBeNull()
        yield* Effect.promise(frame)
        expect(row(el, 500)!.querySelector("span")!.firstChild).toBe(text)
        expect(order(el)).toEqual(all)
      })
    ) as Effect.Effect<void>
  )
})
