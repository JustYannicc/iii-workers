// `createParts`: a primitive as an Effect UI headless component, with a part
// for each slot named in `tags`, typed and read from the primitive's schema.
import type {
  Attrs,
  Feature,
  OptionsOf,
  Part,
  Primitive,
  PrimitiveInstance,
  PropSpec,
  PropsOf,
  SlotName,
  StateOf,
  TypesOf,
} from "@ui-sdk/core"
import {
  attrs as partAttrs,
  directNames,
  handlers as partHandlers,
  isButtonType,
  keep,
  noteEarlyText,
  partState,
  present as isPresent,
  ref,
  renderVersion,
  schemaOf,
  sameSlotState,
  selectedKeys,
  subscribe,
  takeOwnId,
  takesButtonType,
  unwatched,
  yieldToAuthor,
} from "@ui-sdk/core/renderer"
import { Component, Mount, Subscription, UiSchema, View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema, SchemaTransformation, Stream } from "effect"

// What an instance of the component holds beside its Model's version: the
// core instance, made on its first render, and the latest props and controls.
class Core {
  instance: PrimitiveInstance | undefined = undefined
  props: Record<string, unknown> | undefined = undefined
  id = ""
  // While the props are handed over in a render, which then shows what they change.
  applying = false
  // The subscription's `emit`, while the instance runs in a page.
  emit: ((message: CoreMessage) => void) | undefined = undefined
  // A callback per `on<Name>` option, the same for the instance's life.
  callbacks: Record<string, (...args: unknown[]) => unknown> = {}
  // A part's callback per slot prop, the function it wraps and the part's
  // value, the same while the consumer passes the same function, so the
  // part's props hold still.
  slotCallbacks = new Map<
    string,
    WeakMap<object, Map<unknown, (...args: unknown[]) => unknown>>
  >()
  // The parts the latest render made or read, each subscribed once while
  // the instance runs in a page, and the render they were last used in.
  watched = new Map<Part, Watch>()
  round = 0
  // The view read `state` whole, which hears every change that renders.
  whole: (() => void) | boolean = false
  // Renders asked for since the last one, at most one at a time.
  changes = 0
  pending = false
  // Counts changes that reach a part, so `lazy` knows what it built is stale.
  tick = 0
  // What `lazy` built, by its first argument, and what a build records.
  lazies = new Map<unknown, Lazy>()
  recording: Recording | undefined = undefined
}

// What a `lazy` build used: each part with its watch as it was, the places
// it took and whether it read the whole state, which `lazy` hands back to
// the render when it reuses the node.
type Recording = {
  parts: Map<
    Part,
    { watch: Watch; stamp: number; rendered: boolean; asks: Watch["asks"] }
  >
  rendered: Array<[string, Record<string, unknown> | undefined]>
  placed: Array<string>
  version: number | undefined
  // The `lazy` pieces built inside it, and the nodes they gave.
  inner: Array<{
    fn: Function
    args: ReadonlyArray<unknown>
    node: unknown
  }>
}
type Lazy = {
  fn: Function
  args: ReadonlyArray<unknown>
  node: unknown
  round: number
  used: Recording
}

// What a render did with a part: rendered it, whose attributes then follow
// changes other than to live keys alone, and the presence and state it read.
type Watch = {
  round: number
  rendered: boolean
  asks: Array<Ask>
  selected: string
  unsubscribe: (() => void) | undefined
  // The last change that reached what the render used of the part.
  stamp: number
}

// What a view asked of a part: whether it's present, or its state, and the
// keys of the state it read, or "all" once it read them all.
type Ask = {
  props: Record<string, unknown>
  present: boolean
  last: unknown
  keys?: Set<PropertyKey> | "all"
}

// A part's state that notes which keys the view reads, so a change to a key
// it didn't read, like an edge it doesn't show, doesn't run it again.
function tracked(ask: Ask, state: unknown) {
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    return state
  }
  const keys = (ask.keys = new Set())
  const all = () => {
    ask.keys = "all"
  }
  return new Proxy(state, {
    get(target, key, receiver) {
      keys.add(key)
      return Reflect.get(target, key, receiver)
    },
    has(target, key) {
      keys.add(key)
      return Reflect.has(target, key)
    },
    ownKeys(target) {
      all()
      return Reflect.ownKeys(target)
    },
    getOwnPropertyDescriptor(target, key) {
      keys.add(key)
      return Reflect.getOwnPropertyDescriptor(target, key)
    },
  })
}

// Whether what the view read of a part is as it was.
function unchanged(ask: Ask, now: unknown) {
  const { keys, last } = ask
  if (keys === undefined || keys === "all" || !now || !last) {
    return sameState(now, last)
  }
  const before = last as Record<PropertyKey, unknown>
  const after = now as Record<PropertyKey, unknown>
  for (const key of keys) {
    if (!sameSlotState(before[key], after[key])) {
      return false
    }
  }
  return true
}

// Asks for a render once a change reaches what the view showed.
function changed(core: Core) {
  if (core.applying || core.pending || !core.emit) {
    return
  }
  core.pending = true
  core.emit(CoreMessage.Rendered({ version: ++core.changes }))
}

// A state rebuilt with the same values, like a list of the same items, is the
// same, as core compares a slot's state.
function sameState(a: unknown, b: unknown) {
  if (Object.is(a, b)) {
    return true
  }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") {
    return false
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => sameSlotState(left[key], right[key]))
  )
}

type Hub = {
  listeners: Set<(liveOnly: boolean) => void>
  selected: string
  off: () => void
}
const hubs = new WeakMap<Part, Hub>()

// One subscription to a part, shared by the views that read it and its
// elements' attributes, as other adapters keep one a part. It subscribes
// again when what the part selects on changes.
function hear(part: Part, listener: (liveOnly: boolean) => void) {
  const selected = selectedKeys(part)
  let hub = hubs.get(part)
  if (!hub || hub.selected !== selected) {
    hub?.off()
    const listeners = hub?.listeners ?? new Set()
    const off = subscribe(part, (liveOnly) => {
      for (const each of [...listeners]) {
        each(liveOnly)
      }
    })
    hub = { listeners, selected, off }
    hubs.set(part, hub)
  }
  const joined = hub
  joined.listeners.add(listener)
  // A hub made again for the part keeps its listeners, so the last to leave
  // ends whichever hub is current.
  return () => {
    joined.listeners.delete(listener)
    const now = hubs.get(part)
    if (joined.listeners.size === 0 && now?.listeners === joined.listeners) {
      now.off()
      hubs.delete(part)
    }
  }
}

// Subscribes a part the view used, again when what it selects on changes.
function follow(core: Core, part: Part, watch: Watch) {
  const selected = selectedKeys(part)
  if (watch.unsubscribe && watch.selected === selected) {
    return
  }
  watch.unsubscribe?.()
  watch.selected = selected
  watch.unsubscribe = hear(part, () => {
    // A part's element keeps its own attributes current, so only what the
    // view read reruns it.
    const reached = watch.asks.some(
      (ask) =>
        !unchanged(
          ask,
          ask.present ? isPresent(part, ask.props) : partState(part, ask.props)
        )
    )
    if (reached) {
      watch.stamp = ++core.tick
      changed(core)
    }
  })
}

// Notes a part a render used, and subscribes it once the instance runs.
function watchPart(core: Core, part: Part) {
  let found = core.watched.get(part)
  if (!found) {
    core.watched.set(
      part,
      (found = {
        round: core.round,
        rendered: false,
        asks: [],
        selected: "",
        unsubscribe: undefined,
        stamp: ++core.tick,
      })
    )
  } else if (found.round !== core.round) {
    found.round = core.round
    found.rendered = false
    found.asks = []
  }
  if (core.emit) {
    follow(core, part, found)
  }
  return found
}

// Hears every change that renders, for a view that reads `state` whole.
function listenWhole(core: Core, instance: PrimitiveInstance) {
  let version = renderVersion(instance)
  return instance.subscribe(() => {
    if (version !== (version = renderVersion(instance))) {
      changed(core)
    }
  })
}

// Starts a render: drops the parts the one before didn't use.
function startRender(core: Core) {
  for (const [part, found] of core.watched) {
    if (found.round !== core.round) {
      found.unsubscribe?.()
      core.watched.delete(part)
    }
  }
  for (const [key, lazy] of core.lazies) {
    if (lazy.round !== core.round) {
      core.lazies.delete(key)
    }
  }
  core.round++
  core.pending = false
}

// `node` with `now` in place of `was`, copying the elements between them, or
// undefined when `was` isn't among its children.
function swapNode(node: unknown, was: unknown, now: unknown) {
  if (node === was) {
    return now
  }
  const children =
    node && typeof node === "object"
      ? (node as { children?: unknown }).children
      : undefined
  if (!Array.isArray(children)) {
    return undefined
  }
  for (let index = 0; index < children.length; index++) {
    const swapped = swapNode(children[index], was, now)
    if (swapped !== undefined) {
      const copy = children.slice()
      copy[index] = swapped
      return { ...(node as object), children: copy }
    }
  }
  return undefined
}

// Notes what a `lazy` build used of a part.
function record(
  core: Core,
  part: Part,
  watch: Watch,
  use: { rendered?: true; ask?: Watch["asks"][number] }
) {
  const used = core.recording?.parts
  if (!used) {
    return
  }
  let entry = used.get(part)
  if (!entry) {
    used.set(
      part,
      (entry = { watch, stamp: watch.stamp, rendered: false, asks: [] })
    )
  }
  if (use.rendered) {
    entry.rendered = true
  }
  if (use.ask) {
    entry.asks.push(use.ask)
  }
}

// Instances driven by a controller, so parts outside the component, like a
// trigger in a table row, can find them, with what to tell when one changes.
type Entry = {
  instance: PrimitiveInstance | undefined
  watchers: Set<() => void>
}
const controlled = new WeakMap<object, Entry>()

function entryOf(controller: object) {
  let entry = controlled.get(controller)
  if (!entry) {
    controlled.set(
      controller,
      (entry = { instance: undefined, watchers: new Set() })
    )
  }
  return entry
}

// Registers an instance with its controller while it runs in a page, and
// returns what removes it.
function register(controller: unknown, instance: PrimitiveInstance) {
  if (typeof controller !== "object" || controller === null) {
    return () => {}
  }
  const entry = entryOf(controller)
  entry.instance = instance
  entry.watchers.forEach((watch) => watch())
  return () => {
    if (entry.instance === instance) {
      entry.instance = undefined
      entry.watchers.forEach((watch) => watch())
    }
  }
}

// Never on the wire: the server's page state and history entries hold `null`,
// and a client render that adopts them makes its own instance, with the same ids.
const CoreSlot = Schema.Null.pipe(
  Schema.decodeTo(
    Schema.declare((value): value is Core => value instanceof Core, {
      identifier: "UiSdk.Core",
    }),
    SchemaTransformation.transform({
      decode: () => new Core(),
      encode: () => null,
    })
  )
)

const CoreModel = Schema.Struct({ version: Schema.Number, core: CoreSlot })
type CoreModel = typeof CoreModel.Type

const CoreMessage = UiSchema.TaggedEnum({
  // The instance changed something that affects rendering.
  Rendered: { version: Schema.Number },
  // The instance called an `on<Name>` option, and nothing canceled it. A
  // part's callback says which part by its value, like an item's.
  Called: {
    name: Schema.String,
    args: Schema.Array(Schema.Unknown),
    value: Schema.optional(Schema.Unknown),
  },
})
type CoreMessage = typeof CoreMessage.Type

// Options and part props are functions and class instances too, like a
// controller, so they're compared by identity and never encoded.
const Opaque = Schema.declare(
  (value): value is Record<string, unknown> =>
    typeof value === "object" && value !== null,
  { identifier: "UiSdk.Options" }
)

// What an element of a part rendered with: the author's attributes, the
// native ones the slot adds, the part's props, and all its attributes. The
// render fills it as it builds the element.
type Shown = {
  author: Readonly<Record<string, string>>
  native: Readonly<Record<string, string>> | undefined
  props: Record<string, unknown>
  attrs: Readonly<Record<string, unknown>>
  // Attributes the slot leaves to the part it shares its element with.
  yielded?: ReadonlyArray<string> | undefined
  // The style Effect UI was given as the element's property, in the browser.
  style?: string | undefined
}

const sameRecord = (
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined
) => {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.is(a[key], b[key]))
  )
}

// The element a part binds: its part, the same object while its key holds,
// and what it rendered with, which is new only when a render changed it.
const BindArgs = Schema.Struct({
  part: Schema.declare((value): value is Part => typeof value === "object", {
    identifier: "UiSdk.Part",
  }),
  shown: Schema.declare(
    (value): value is Shown => typeof value === "object" && value !== null,
    { identifier: "UiSdk.Shown" }
  ).pipe(
    Schema.overrideToEquivalence(
      () => (a: Shown, b: Shown) =>
        sameRecord(a.attrs, b.attrs) &&
        a.style === b.style &&
        sameRecord(a.author, b.author) &&
        sameRecord(a.native, b.native) &&
        sameRecord(a.props, b.props)
    )
  ),
})

// A part's attributes now, over the author's and the slot's native ones.
const attrsNow = (part: Part, shown: Shown) => ({
  ...shown.author,
  ...shown.native,
  ...mergeAttrs(shown.author, partAttrs(part, shown.props), shown.yielded),
})

// A URL's scheme as Effect UI's renderer reads it, ignoring ASCII controls and
// spaces anywhere in it, as browsers do.
// oxlint-disable-next-line no-control-regex
const ignoredInScheme = /[\u0000-\u0020]/g
const schemeName = /^[a-zA-Z][a-zA-Z0-9+.-]*$/
function scriptUrl(url: string) {
  const colon = url.indexOf(":")
  const found =
    colon === -1 ? "" : url.slice(0, colon).replace(ignoredInScheme, "")
  return (
    schemeName.test(found) &&
    ["javascript", "vbscript"].includes(found.toLowerCase())
  )
}
const urlNames = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "xlink:href",
  "data",
])

let scratch: CSSStyleDeclaration | undefined
let scratchNext: CSSStyleDeclaration | undefined

// Writes one attribute as Effect UI's renderer would. A style goes on by
// property, which a policy without `style-src-attr` allows, as the other
// frameworks write it, keeping what others set since `previous`.
function writeAttr(
  el: HTMLElement,
  name: string,
  value: unknown,
  previous: unknown
) {
  const text = value === undefined || value === null ? undefined : String(value)
  const safe =
    text !== undefined && urlNames.has(name) && scriptUrl(text)
      ? undefined
      : text
  if (name !== "style" || el.style === undefined) {
    if (safe === undefined) {
      el.removeAttribute(name)
    } else {
      el.setAttribute(name, safe)
    }
    return
  }
  const style = el.style
  const before = (scratch ??= document.createElement("div").style)
  const after = (scratchNext ??= document.createElement("div").style)
  before.cssText = previous === undefined ? "" : String(previous)
  after.cssText = safe ?? ""
  for (let index = 0; index < before.length; index++) {
    const property = before[index]!
    if (
      after.getPropertyValue(property) === "" &&
      style.getPropertyValue(property) === before.getPropertyValue(property)
    ) {
      style.removeProperty(property)
    }
  }
  for (let index = 0; index < after.length; index++) {
    const property = after[index]!
    style.setProperty(
      property,
      after.getPropertyValue(property),
      after.getPropertyPriority(property)
    )
  }
}

// In the browser Effect UI gets a part's style as the `style` property, for
// that policy. Setting it drops what core wrote, so it only ever gets the
// first one, and `keepAttrs` writes the changes. The server writes it.
const madeWith = new WeakMap<Part, Map<string, string | undefined>>()
function handStyle(
  part: Part,
  key: string,
  attrs: Record<string, string | undefined>
) {
  if (typeof document === "undefined") {
    return undefined
  }
  let made = madeWith.get(part)
  if (!made) {
    madeWith.set(part, (made = new Map()))
  }
  if (!made.has(key)) {
    made.set(key, attrs.style)
  }
  const style = made.get(key)
  if (style !== undefined) {
    attrs.style = undefined
  }
  return style
}

// A new text field shows its value from the attribute, with the caret at the
// start. Other frameworks write the value property, which puts it at the end,
// so a field moved into a sheet's header and focused keeps typing at the end.
function caretAtEnd(el: HTMLElement) {
  const field = el as HTMLInputElement
  if (
    (el.localName !== "input" && el.localName !== "textarea") ||
    field.value === "" ||
    field.value !== field.defaultValue ||
    el.ownerDocument.activeElement === el
  ) {
    return
  }
  try {
    field.setSelectionRange(field.value.length, field.value.length)
  } catch {
    // A type without a selection, such as `email` or `number`.
  }
}

// A field shows its `value` attribute only until someone types in it. The
// other frameworks write the property, so a field that still shows the value
// it was given, like a search emptied as its list closes, shows the new one.
function followValue(el: HTMLElement, value: unknown, previous: unknown) {
  const field = el as HTMLInputElement
  if (
    (el.localName !== "input" && el.localName !== "select") ||
    field.type === "file" ||
    previous === undefined ||
    field.value !== String(previous)
  ) {
    return
  }
  const text = value === undefined || value === null ? "" : String(value)
  if (field.value !== text) {
    field.value = text
  }
}

// A server renders a textarea's `value` as its text, which a form sends before
// the page runs. Once bound, core writes the live value.
function withText<B extends View.ElementBuilder<any, any, any, any>>(
  node: B,
  attrs: Record<string, string | undefined>
) {
  if (node.tag !== "textarea" || attrs.value === undefined) {
    return node.attrs(attrs as Record<string, string>)
  }
  const { value, ...rest } = attrs
  const filled = node.attrs(rest as Record<string, string>)
  return typeof document === "undefined" ? filled.prop("value", value) : filled
}

// Gives Effect UI a part's style as the element's property, from `handStyle`.
const withStyle = <B extends { prop(name: string, value: unknown): B }>(
  node: B,
  style: string | undefined
) => (style === undefined ? node : node.prop("style", style))

// Keeps an element's part attributes current as its part changes, as other
// frameworks do without a render. A render that changes them writes them too,
// and this goes on from what the render left on the element.
function keepAttrs(el: HTMLElement, part: Part, shown: Shown) {
  let current = { part, shown }
  let onElement: Record<string, unknown> = { ...shown.attrs }
  // A style given as the property is the one the element was first made
  // with, which may be older than this render's.
  if (shown.style !== undefined && shown.style !== shown.attrs.style) {
    writeAttr(el, "style", shown.attrs.style, shown.style)
  }
  const sync = () => {
    // A part that's no longer present keeps what it has until the view
    // drops its element, like the ending style of an exit that just ended.
    const leaving = !isPresent(current.part)
    const kept: Record<string, unknown> = {}
    const now = attrsNow(current.part, current.shown)
    // A textarea's value is its text, which core writes once bound.
    const skip = [
      ...(directNames(current.part) ?? []),
      ...(el.localName === "textarea" ? ["value"] : []),
    ]
    for (const name of new Set([
      ...Object.keys(onElement),
      ...Object.keys(now),
    ])) {
      const value = (now as Record<string, unknown>)[name]
      if (
        skip.includes(name) ||
        Object.is(value, onElement[name]) ||
        (leaving && value === undefined)
      ) {
        if (leaving && value === undefined) {
          kept[name] = onElement[name]
        }
        continue
      }
      writeAttr(el, name, value, onElement[name])
      if (name === "value") {
        followValue(el, value, onElement[name])
      }
    }
    onElement = { ...now, ...kept }
  }
  const listen = () =>
    hear(current.part, (liveOnly) => {
      if (!liveOnly) {
        sync()
      }
    })
  let unsubscribe = listen()
  return {
    // A render built the element again: it wrote the attributes that
    // changed between its renders, and the element keeps the rest. A style
    // given as the property it wrote only when that changed.
    rendered(part: Part, next: Shown) {
      const before = current.shown.attrs
      for (const name of new Set([
        ...Object.keys(before),
        ...Object.keys(next.attrs),
      ])) {
        if (name === "style" && next.style !== undefined) {
          continue
        }
        if (!Object.is(before[name], next.attrs[name])) {
          if (name === "value") {
            followValue(el, next.attrs[name], onElement[name])
          }
          onElement[name] = next.attrs[name]
        }
      }
      if (next.style !== undefined && next.style !== current.shown.style) {
        onElement.style = next.style
      }
      const resubscribe =
        part !== current.part || selectedKeys(part) !== hubs.get(part)?.selected
      current = { part, shown: next }
      if (resubscribe) {
        unsubscribe()
        unsubscribe = listen()
      }
      sync()
    },
    release: () => unsubscribe(),
  }
}

// Effect UI writes the attributes and attaches the events to each element, so
// every element of a part with no key, like a dialog's close buttons, gets
// them. Core keeps current the attributes it owns, like the highlighted item's.
const host = { by: "framework", attaches: "all" } as const

// Attaches a part's handlers to one element and returns the cleanup. Effect UI
// attaches the author's listeners as it builds the element, before it mounts,
// so they run first and can cancel, as core's skip events already canceled.
function listen(part: Part, el: HTMLElement) {
  const handlers = Object.entries(partHandlers(part)) as [
    string,
    (event: Event) => void,
  ][]
  for (const [type, handler] of handlers) {
    el.addEventListener(type, handler)
  }
  return () => {
    for (const [type, handler] of handlers) {
      el.removeEventListener(type, handler)
    }
  }
}

// Effect UI runs an author's click handler from its container's capture
// listener, before a part can refuse it, so a click on a disabled part stops
// at the window first, as it never reaches onClick in the other frameworks.
const bound = new WeakSet<Element>()
const ownControl = "a[href], button, input, select, textarea, [tabindex]"
const guarded = new WeakSet<Window>()
function guardDisabled(el: HTMLElement) {
  bound.add(el)
  const view = el.ownerDocument.defaultView
  if (!view || guarded.has(view)) {
    return
  }
  guarded.add(view)
  view.addEventListener(
    "click",
    (event) => {
      // Only the part clicked refuses it: a disabled group still lets the
      // author's own buttons and links inside it work.
      let node = event.target as Element | null
      while (node && !bound.has(node) && !node.matches(ownControl)) {
        node = node.parentElement
      }
      if (
        node &&
        bound.has(node) &&
        node.getAttribute("aria-disabled") === "true"
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    },
    true
  )
}

// What a popup's api has, from its controller, that closes it as core does.
type PopupApi = {
  close: (options: {
    reason: string
    event: Event
    returnValue?: string
  }) => boolean
  getPayload: () => unknown
}
const isPopup = (api: unknown): api is PopupApi =>
  typeof (api as PopupApi | undefined)?.close === "function" &&
  typeof (api as PopupApi | undefined)?.getPayload === "function"

// Effect UI's host cancels every `method="dialog"` submit, and core leaves a
// popup open on a cancelled one, so the innermost popup's content closes on
// it here, before core, as core does for one that goes through.
const dialogSubmits = new WeakSet<Event>()
function closeOnDialogSubmit(el: HTMLElement, part: () => Part) {
  const onSubmit = (event: Event) => {
    const { slot, api } = part()
    if (slot !== "content" || !isPopup(api) || dialogSubmits.has(event)) {
      return
    }
    dialogSubmits.add(event)
    const form = event.target as HTMLFormElement
    const submitter = (event as SubmitEvent)
      .submitter as HTMLButtonElement | null
    const method =
      submitter?.getAttribute("formmethod") ?? form.getAttribute("method")
    if (!event.defaultPrevented || method?.toLowerCase() !== "dialog") {
      return
    }
    api.close({
      reason: "close-press",
      event,
      returnValue: submitter?.value || undefined,
    })
  }
  el.addEventListener("submit", onSubmit)
  return () => el.removeEventListener("submit", onSubmit)
}

// The server's content of an element the core fills once bound, taken out
// before hydration matches the element and put back for the core to read.
const served = new WeakMap<Element, ReadonlyArray<Node>>()
const bindings = new WeakSet<Element>()
function keepServed(id: string | undefined) {
  const el = id ? document.getElementById(id) : null
  if (el && !bindings.has(el) && !served.has(el)) {
    served.set(el, [...el.childNodes])
    el.replaceChildren()
  }
}

/**
 * Binds a part to its element while it's in the page. A part keyed anew, like
 * an item given another value, binds in its place.
 */
// The element each part is bound to. Elements that swap parts, like tabs
// reversed in place, rebind one at a time, so one lets go of its old part
// only while that part is still its own.
const boundTo = new WeakMap<Part, HTMLElement>()

function bindTo(part: Part, el: HTMLElement) {
  boundTo.set(part, el)
  ref(part, host)(el)
}

function unbindFrom(part: Part, el: HTMLElement) {
  if (boundTo.get(part) === el) {
    boundTo.delete(part)
    ref(part, host)(null)
  }
}

const BindPart = Mount.makeStream(
  "BindPart",
  { args: BindArgs },
  (node: unknown, args, changes) => {
    // Lets go of the part the element holds now, after any rebinds.
    const state = { release: () => {} }
    return Stream.callback<never>(() =>
      // A part goes on any element, so the host node isn't typed.
      Effect.acquireRelease(
        Effect.sync(() => {
          const el = node as HTMLElement
          let current = args.part
          let unlisten = listen(args.part, el)
          const attrs = keepAttrs(el, args.part, args.shown)
          guardDisabled(el)
          const unlistenSubmit = closeOnDialogSubmit(el, () => current)
          caretAtEnd(el)
          // A kept child's nodes mount before they're back in the page, and a
          // browser shows a popover only once it's there, so binding waits.
          const kept = served.get(el)
          served.delete(el)
          bindings.add(el)
          if (kept) {
            el.replaceChildren(...kept)
          }
          let placed = false
          let released = false
          let waiting = 0
          const place = () => {
            waiting = 0
            if (released) {
              return
            }
            if (el.isConnected) {
              placed = true
              bindTo(current, el)
            } else {
              waiting = requestAnimationFrame(place)
            }
          }
          // The core takes over server content after hydration has matched.
          if (el.isConnected && !kept) {
            place()
          } else {
            queueMicrotask(place)
          }
          state.release = () => {
            released = true
            cancelAnimationFrame(waiting)
            unlisten()
            unlistenSubmit()
            attrs.release()
            if (placed) {
              unbindFrom(current, el)
            }
          }
          return (next: Part, shown: Shown) => {
            attrs.rendered(next, shown)
            if (next !== current) {
              unlisten()
              if (placed) {
                unbindFrom(current, el)
              }
              current = next
              unlisten = listen(next, el)
              if (placed) {
                bindTo(current, el)
              }
            }
          }
        }).pipe(
          Effect.tap((rebind) =>
            Effect.forkScoped(
              Stream.runForEach(changes, ({ part, shown }) =>
                Effect.sync(() => rebind(part, shown))
              )
            )
          )
        ),
        () => Effect.sync(() => state.release())
      ).pipe(Effect.andThen(Effect.never))
    )
  }
)

// A parser function reads an attribute, which only custom elements have.
const kindOf = (spec: PropSpec) =>
  typeof spec === "string"
    ? spec
    : typeof spec === "object"
      ? spec.kind
      : "value"

// "tab-icon" is "TabIcon", and "tabIcon" for a part's key.
const pascal = (name: string) =>
  name.replace(/(^|-)(\w)/g, (_, _dash, char: string) => char.toUpperCase())
const camel = (name: string) =>
  name.replace(/-(\w)/g, (_, char: string) => char.toUpperCase())

// A list's api, whose items' values key their parts.
type ListApi = { internal: { keyOf: (value: unknown) => string } }

// Joins what the part adds to what the author gave, where the browser reads a list.
function joined(name: string, author: string, own: string) {
  if (name === "class") {
    return `${author} ${own}`
  }
  if (name === "style") {
    return `${own.replace(/;?\s*$/, ";")}${author}`
  }
  return own
}

// A part in one render: its slot, and the item it stands for, if any.
function renderedKey(slot: string, props?: Record<string, unknown>) {
  const item = props?.id ?? props?.value
  return item === undefined ? slot : `${slot}\u0000${String(item)}`
}

/**
 * A part's attributes over the author's, as the other adapters merge them:
 * the part's win, but for an `id` and what `yieldToAuthor` leaves to the
 * author. Classes join, and the author's style comes after the part's.
 */
function mergeAttrs(
  author: Readonly<Record<string, string>>,
  attrs: Attrs,
  yielded?: ReadonlyArray<string>
) {
  const own = yieldToAuthor(attrs, (name) => author[name] != null)
  const result: Record<string, string | undefined> = {}
  for (const name in own) {
    const value = own[name]
    if (
      value === undefined ||
      (author[name] != null && (name === "id" || yielded?.includes(name)))
    ) {
      continue
    }
    const given = author[name]
    result[name] =
      given != null && (name === "class" || name === "style")
        ? joined(name, given, value)
        : value
  }
  return result
}

/**
 * A text control's native `disabled`, `readonly` and `required`, from the
 * slot props of the same names.
 * @internal
 */
const controlAttrs = (props: Record<string, unknown>) => ({
  disabled: props.disabled ? "" : undefined,
  readonly: props.readOnly ? "" : undefined,
  required: props.required ? "" : undefined,
})

// A slot's native attributes the author didn't set, without the absent ones.
function nativeAttrs(
  author: Readonly<Record<string, string>>,
  attrs: Record<string, string | undefined>
) {
  const result: Record<string, string> = {}
  for (const name in attrs) {
    const value = attrs[name]
    if (value !== undefined && author[name] == null) {
      result[name] = value
    }
  }
  return result
}

// The callbacks among a schema's props, as `on<Name>` keys. An action, like a
// menu's `onAction`, is one too.
const callbacksOf = (schema: Record<string, PropSpec>) =>
  Object.keys(schema).filter((key) =>
    ["callback", "action"].includes(kindOf(schema[key]))
  )

// The event an `on<Name>` option emits: `<Name>`, with the callback's
// arguments. An action not named `on<Name>`, like a button's `action`, emits
// its name in Pascal case.
const eventOf = (key: string) =>
  /^on[A-Z]/.test(key) ? key.slice(2) : pascal(key)

// An action's return value matters, so a part's action runs only when the
// consumer passes one. A component's own actions always emit their event.
const isAction = (spec: PropSpec) => kindOf(spec) === "action"

// What stands in for a callback the consumer didn't pass.
const none = {}

// "tab-icon" is `TabIcon`.
type Pascal<Name extends string> = Name extends `${infer Head}-${infer Tail}`
  ? `${Capitalize<Head>}${Pascal<Tail>}`
  : Capitalize<Name>
// "tab-icon" is `tabIcon`.
type Camel<Name extends string> = Uncapitalize<Pascal<Name>>

// The options that are callbacks, and a button's `action`.
type CallbackKeys<Options> = {
  [Key in keyof Options & (`on${string}` | "action")]-?: NonNullable<
    Options[Key]
  > extends (...args: never[]) => unknown
    ? Key
    : never
}[keyof Options & (`on${string}` | "action")]
type CallbackArgs<Options, Key extends keyof Options> = Parameters<
  Extract<NonNullable<Options[Key]>, (...args: never[]) => unknown>
>

/**
 * A component's events: `<Name>` for each `on<Name>` option, and `Action` for
 * an `action`, with the arguments it was called with, sent once nothing
 * canceled the change.
 * @experimental
 */
type PartsEvents<Options> = {
  [Key in CallbackKeys<Options>]: {
    readonly _tag: Key extends `on${infer Name}` ? Name : "Action"
    readonly args: Readonly<CallbackArgs<Options, Key>>
  }
}[CallbackKeys<Options>]

// A part's events: `<Slot><Name>` for each `on<Name>` prop of a slot, like
// `ItemOpenChangeComplete` for an accordion item's, sent the same way, with
// the part's `value` when it has one.
type SlotEvents<P extends Primitive> = {
  [S in SlotName<P>]: PartsEvents<PropsOf<P, S>> extends infer Event
    ? Event extends { readonly _tag: infer Name extends string }
      ? Omit<Event, "_tag"> & {
          readonly _tag: `${Pascal<S & string>}${Name}`
        } & ("value" extends keyof PropsOf<P, S>
            ? { readonly value?: PropsOf<P, S>["value"] }
            : {})
      : never
    : never
}[SlotName<P>]

// Every slot's props may be left out when none of them is required.
type PartArgs<Props> = {} extends Props ? [props?: Props] : [props: Props]

/**
 * What the `view` closure of a component `createParts` made gets: the
 * instance's state and api, whether a slot's element should exist, a slot's
 * state, and a part for each slot named in `tags`, in camel case.
 * @experimental
 */
type Parts<
  P extends Primitive,
  Tags extends { [S in SlotName<P>]?: string },
> = {
  /** The core instance, with its `get()`, `part()` and `api`. */
  readonly instance: ReturnType<P>
  /** The methods its definition declares, like Tabs' `setValue`. */
  readonly api: TypesOf<P>["api"]
  /** The instance's state, as this render shows it. */
  readonly state: TypesOf<P>["state"]
  /** Whether a slot's element should exist, like a selected tab's panel. */
  present: <S extends SlotName<P>>(slot: S, props?: PropsOf<P, S>) => boolean
  /** A slot's state, which its data attributes show too. */
  stateOf: <S extends SlotName<P>>(
    slot: S,
    props?: PropsOf<P, S>
  ) => StateOf<P, S>
  /**
   * What `fn` builds from `h`, these parts and `args`, built again only when
   * an argument changes, compared with `===`, or what it rendered or read of
   * a part does, like `h.lazy`. The first argument tells calls apart, like
   * an item's value. Declare `fn` outside the view.
   */
  lazy: <H, A extends ReadonlyArray<unknown>, Msg>(
    h: H,
    fn: (h: H, parts: Parts<P, Tags>, ...args: A) => View.Content<Msg, never>,
    ...args: A
  ) => View.Node<Msg, never>
} & {
  readonly [S in keyof Tags & SlotName<P> as Camel<S & string>]: View.Part<
    string,
    PartArgs<PropsOf<P, S>>
  >
}

/**
 * The parts a component's `view` gets, like `PartsOf<typeof Slider>`, for a
 * function that builds some of them, as `lazy` takes.
 * @experimental
 */
type PartsOf<C> =
  C extends PartsComponent<infer P, infer Tags> ? Parts<P, Tags> : never

/**
 * The headless component `createParts` makes: its props are the primitive's
 * options, and its events are their callbacks and its parts'.
 * @experimental
 */
type PartsComponent<
  P extends Primitive,
  Tags extends { [S in SlotName<P>]?: string },
> = Component.Headless<
  OptionsOf<P>,
  PartsEvents<OptionsOf<P>> | SlotEvents<P>,
  Parts<P, Tags>,
  never,
  never,
  never
>

// The slots a feature adds, by name: none for a feature whose slots aren't
// known, like one from a list typed `Feature[]`, whose parts may not exist.
type FeatureSlot<F> =
  F extends Feature<any, infer Slots>
    ? string extends keyof Slots
      ? never
      : keyof Slots & string
    : never

/**
 * A component `createParts` made, which `with` makes again with features,
 * each adding a part for each of its slots that `optional` names, like
 * `Select.with(selectSelectAll)` for a select with a "Select all" item.
 * @experimental
 */
type PartsComponentWith<
  P extends Primitive,
  Tags extends { [S in SlotName<P>]?: string },
  Optional extends { [S in SlotName<P>]?: string },
> = PartsComponent<P, Tags> & {
  /** This component with the parts of these features' slots too. */
  with: <const F extends ReadonlyArray<Feature<TypesOf<P>["api"]>>>(
    ...features: F
  ) => PartsComponentWith<
    P,
    Tags & Pick<Optional, FeatureSlot<F[number]> & keyof Optional>,
    Optional
  >
}

/**
 * A primitive that also takes `Extra` options, like the control id a Field
 * gives the number input it labels, which the other adapters pass themselves.
 * @internal
 */
type WithOptions<P extends Primitive, Extra extends object> = ((
  options: any
) => Omit<ReturnType<P>, "types"> & {
  types: Omit<TypesOf<P>, "options"> & {
    options: TypesOf<P>["options"] & Extra
  }
}) & { [K in keyof P]: P[K] }

/**
 * How `createParts` builds a component: its name, and the features whose
 * slots it adds, like a menu's checkbox items.
 * @experimental
 */
type PartsOptions = {
  /** The component's name, the primitive's in Pascal case unless given. */
  readonly name?: string
  /** Features that add slots, each used the first time one of its parts renders. */
  readonly features?: ReadonlyArray<Feature>
  /**
   * The tags of slots that a feature adds, like a select's `select-all`.
   * The component leaves these parts out, so its bundle leaves the feature's
   * code out too, until the author makes it again `with` the feature.
   */
  readonly optional?: { readonly [slot: string]: string }
  /**
   * Callback options the instance gets only when the consumer passes them,
   * since having one changes what it does, like a textarea's `onSubmit`,
   * without which its shortcut submits the form.
   */
  readonly given?: ReadonlyArray<string>
  /**
   * Slots whose element is a text field showing the component's `value`, or
   * its `defaultValue` where it starts. A controlled value goes back when the
   * parent keeps it, as Effect UI does for its own controlled fields.
   */
  readonly textValue?: ReadonlyArray<string>
  /**
   * Repeated slots that core keys by a made `value` and names itself, like a
   * field's errors: each element without a `value` gets one from its place,
   * and its `id` stays the author's.
   */
  readonly madeValue?: ReadonlyArray<string>
  /**
   * Slots keyed by their name unless the author keys them, like a popup's
   * sheet viewport, so content a render moves into it leaves its old element
   * instead of having it made over into the viewport.
   */
  readonly ownKey?: ReadonlyArray<string>
  /**
   * Native attributes a slot's element takes from its props or the
   * component's, like a field control's `name`, which the other adapters
   * put on the element themselves. The author's own attributes win.
   */
  readonly native?: {
    readonly [slot: string]: (
      props: Record<string, unknown>,
      options: Record<string, unknown>,
      tag: string
    ) => Record<string, string | undefined>
  }
  /**
   * What tells a slot's repeated parts apart when the author gives no `id`:
   * a prop, like a pagination link's `page`, or a key from the props, like a
   * chip's for its value, which may be an object.
   */
  readonly keyBy?: {
    readonly [slot: string]:
      | string
      | ((
          props: Record<string, unknown>,
          instance: PrimitiveInstance
        ) => string | undefined)
  }
  /**
   * Attributes a slot leaves to the element it shares with another part, like
   * a field control's `data-slot`: the control stays its own part for styling.
   */
  readonly yieldTo?: {
    readonly [slot: string]: ReadonlyArray<string>
  }
  /**
   * What a slot's element holds in a server render, for one the core fills
   * once bound, like a token input's editor. The client keeps that markup
   * for the core to read.
   */
  readonly serverContent?: {
    readonly [slot: string]: (
      instance: PrimitiveInstance
    ) => View.Content<never>
  }
}

/**
 * A primitive as a headless Effect UI component: its props are the
 * primitive's options, its events their callbacks, and its parts the slots
 * named in `tags`, in camel case. The consumer's `view` closure applies each
 * part to an element of its own, like `tabs.tab(h.button, { value })`, and
 * reads `present` for parts that come and go, like a tab's panel.
 *
 * A callback option runs as it's called, so it can cancel the change, and
 * the component emits it as the event `<Name>` after, with its arguments,
 * for the consumer's `onEmit`. Each part takes the slot's props, and the
 * element's own attributes from the consumer's chain, which win for an `id`.
 *
 * @example
 * const Tabs = createParts(tabs, { list: "div", tab: "button", panel: "div" })
 * @experimental
 */
// check-code: allow return-type recursive, since `with` makes the component again.
function createParts<
  P extends Primitive,
  const Tags extends { [S in SlotName<P>]?: string },
  const Optional extends { [S in SlotName<P>]?: string } = {},
>(
  primitive: P,
  tags: Tags,
  options: PartsOptions & { readonly optional?: Optional } = {}
): PartsComponentWith<P, Tags, Optional> {
  const features = options.features ?? []
  const base = schemaOf(primitive)
  // A feature's slots, like a menu's checkbox items, read like the primitive's own.
  const schema = {
    options: base.options,
    slots: Object.assign(
      {},
      base.slots,
      ...features.map((feature) =>
        Object.fromEntries(
          Object.entries(feature.slots).map(([slot, definition]) => [
            slot,
            (definition as { props?: Record<string, PropSpec> }).props ?? {},
          ])
        )
      )
    ) as Record<string, Record<string, PropSpec>>,
  }
  const name = options.name ?? pascal(primitive.name)
  // A feature's slots add its code to the instance the first time one renders,
  // so a menu that never renders a checkbox item never runs it.
  const featureOf = new Map<string, Feature>(
    features.flatMap((feature) =>
      Object.keys(feature.slots).map((slot) => [slot, feature] as const)
    )
  )
  const callbacks = callbacksOf(schema.options)
  const madeValue = new Set(options.madeValue ?? [])
  const ownKey = new Set(options.ownKey ?? [])
  const onlyGiven = new Set(options.given ?? [])
  // Each slot's callback props, which emit `<Slot><Name>` after they run.
  const slotCallbacks = Object.fromEntries(
    Object.entries(schema.slots).map(([slot, props]) => [
      slot,
      callbacksOf(props),
    ])
  )
  const slotEventOf = (slot: string, key: string) =>
    `${pascal(slot)}${eventOf(key)}`
  const eventNames = [
    ...callbacks.map(eventOf),
    ...Object.entries(slotCallbacks).flatMap(([slot, keys]) =>
      keys.map((key) => slotEventOf(slot, key))
    ),
  ]
  const keyed = new Set(
    Object.entries(schema.slots).flatMap(([slot, props]) =>
      Object.values(props).some((spec) => kindOf(spec) === "key") ? [slot] : []
    )
  )
  // `id` props a slot makes unique when they're left out.
  const ids = Object.fromEntries(
    Object.entries(schema.slots).map(([slot, props]) => [
      slot,
      Object.keys(props).filter((prop) => kindOf(props[prop]) === "id"),
    ])
  )

  // Typed by `PartsEvents`, so the Schema only checks the tags.
  const Events: Schema.Codec<any, any> =
    eventNames.length === 0
      ? Schema.Never
      : UiSchema.TaggedEnum(
          Object.fromEntries(
            eventNames.map((event) => [
              event,
              { args: Schema.Array(Schema.Unknown) },
            ])
          )
        )

  // The options the instance gets: the props, with callbacks that also
  // emit their event, and the instance's id.
  function optionsOf(core: Core) {
    const options: Record<string, unknown> = { ...core.props, id: core.id }
    for (const key of callbacks) {
      if (onlyGiven.has(key) && typeof core.props?.[key] !== "function") {
        delete options[key]
        continue
      }
      options[key] = core.callbacks[key] ??= (...args: unknown[]) => {
        const result = (core.props?.[key] as Function | undefined)?.(...args)
        if (!(args[1] as { canceled?: boolean } | undefined)?.canceled) {
          core.emit?.(CoreMessage.Called({ name: eventOf(key), args }))
        }
        return result
      }
    }
    return options as OptionsOf<P>
  }

  // The instance, made on the first render with what it renders, and
  // handed new props on each render after.
  function instanceOf(core: Core, props: object, id: string) {
    if (!core.instance) {
      core.props = props as Record<string, unknown>
      core.id = id
      noteEarlyText()
      core.instance = unwatched(() => primitive(optionsOf(core)))
    } else if (core.props !== props) {
      core.props = props as Record<string, unknown>
      core.applying = true
      try {
        core.instance.setOptions(optionsOf(core))
      } finally {
        core.applying = false
      }
    }
    return core.instance as ReturnType<P>
  }

  // A slot's props, with `id` props left out made unique, and a keyed
  // part's id from its list's key.
  function slotProps(
    instance: PrimitiveInstance,
    slot: string,
    given: Record<string, unknown> | undefined,
    unique: (prop: string, key: string | undefined) => string,
    core: Core,
    nth?: string
  ) {
    const props: Record<string, unknown> = { ...given }
    // A part's callbacks emit their event after they run, and its actions do
    // when the consumer passes one, as the component's own callbacks do.
    for (const prop of slotCallbacks[slot] ?? []) {
      const own = props[prop]
      const spec = schema.slots[slot]![prop]!
      if (typeof own !== "function" && (isAction(spec) || own != null)) {
        continue
      }
      const name = `${slot}\u0000${prop}`
      let wrapped = core.slotCallbacks.get(name)
      if (!wrapped) {
        core.slotCallbacks.set(name, (wrapped = new WeakMap()))
      }
      const fn = (own as ((...args: unknown[]) => unknown) | undefined) ?? none
      let byValue = wrapped.get(fn)
      if (!byValue) {
        wrapped.set(fn, (byValue = new Map()))
      }
      const value = props.value
      let callback = byValue.get(value)
      if (!callback) {
        const event = slotEventOf(slot, prop)
        callback = (...args: unknown[]) => {
          const result =
            fn === none
              ? undefined
              : (fn as (...a: unknown[]) => unknown)(...args)
          if (!(args[1] as { canceled?: boolean } | undefined)?.canceled) {
            core.emit?.(
              CoreMessage.Called({
                name: event,
                args,
                ...(value !== undefined && { value }),
              })
            )
          }
          return result
        }
        byValue.set(value, callback)
      }
      props[prop] = callback
    }
    if (keyed.has(slot) && "value" in props) {
      props.id = (instance.api as ListApi).internal.keyOf(props.value)
    }
    if (madeValue.has(slot)) {
      if (props.value == null && nth !== undefined) {
        props.value = nth
      }
      return props
    }
    // A part keyed by its value, like an item, takes an id of its own from it,
    // and one with neither, like a toolbar's second button, from its place.
    const key =
      (props.id as string | undefined) ??
      (props.value == null ? nth : String(props.value))
    for (const prop of ids[slot] ?? []) {
      if (props[prop] === undefined) {
        props[prop] = unique(slot, key)
      }
    }
    return props
  }

  // `with` makes the component once for each set of features, in any order
  // or number of calls, so an author who calls it in a view keeps the same
  // component, which Effect UI matches by identity.
  const made = (options as { made?: Array<[Set<Feature>, unknown]> }).made ?? []
  const withFeatures = (...more: ReadonlyArray<Feature>) => {
    const optional: Record<string, string> = options.optional ?? {}
    for (const feature of more) {
      if (!Object.keys(feature.slots).every((slot) => slot in optional)) {
        throw new Error(
          `${name}.with() got a feature whose parts aren't ${name}'s optional parts.`
        )
      }
    }
    const all = new Set([...features, ...more])
    if (all.size === features.length) {
      return component
    }
    const found = made.find(
      ([set]) => set.size === all.size && [...all].every((f) => set.has(f))
    )
    if (found) {
      return found[1]
    }
    const added = Object.fromEntries(
      Object.entries(optional).filter(([slot]) =>
        [...all].some((feature) => slot in feature.slots)
      )
    )
    const next = createParts(
      primitive,
      { ...tags, ...added } as Tags,
      {
        ...options,
        features: [...all],
        made,
      } as typeof options
    )
    made.push([all, next])
    return next
  }

  const component = Html.component({
    name,
    props: Opaque,
    model: CoreModel,
    message: CoreMessage,
    events: Events,
  }).make({
    init: () => ({ version: 0, core: new Core() }),
    update: ($, message) =>
      CoreMessage.match(message, {
        Rendered: ({ version }) =>
          version === $.model.version ? $.model : $.evolve({ version }),
        Called: ({ name, args, value }) =>
          $.emit({
            _tag: name,
            args,
            ...(value !== undefined && { value }),
          } as never) as never,
      }),
    subscriptions: ({ model }) => [
      Subscription.direct<Core, CoreMessage>(
        "ui-sdk",
        undefined,
        model.core,
        (_context, { emit }) => {
          const core = model.core
          const instance = core.instance
          if (!instance) {
            return () => {}
          }
          core.emit = (message) => emit(message)
          // What reaches outside the instance, like its controller, starts
          // once it runs in a page, since a server never stops it.
          keep(instance)
          const unregister = register(core.props?.controller, instance)
          for (const [part, found] of core.watched) {
            follow(core, part, found)
          }
          if (core.whole === true) {
            core.whole = listenWhole(core, instance)
          }
          return () => {
            for (const found of core.watched.values()) {
              found.unsubscribe?.()
              found.unsubscribe = undefined
            }
            if (typeof core.whole === "function") {
              core.whole()
              core.whole = true
            }
            unregister()
            core.emit = undefined
            // Leaving the page settles a pending controller `open()` and detaches the controller.
            instance.destroy()
          }
        }
      ),
    ],
    parts: (p, model) => {
      startRender(model.core)
      const instance = instanceOf(
        model.core,
        p.props,
        `ui-sdk-${p.id("root")}`
      ) as unknown as PrimitiveInstance
      const unique = (slot: string, key: string | undefined) => p.id(slot, key)
      const partOf = (
        slot: string,
        props?: Record<string, unknown>,
        nth?: string
      ) => {
        const feature = featureOf.get(slot)
        if (feature) {
          instance.use(feature)
        }
        return instance.part(
          slot,
          slotProps(instance, slot, props, unique, model.core, nth) as never
        )
      }
      // Elements that take an id-making slot with no id or value: the first
      // keeps the slot's id and each later one gets one from its place, as
      // React's useId would, so a toolbar's buttons are separate parts.
      const placed = new Map<string, number>()
      const placeOf = (slot: string, props?: Record<string, unknown>) => {
        if (
          (!ids[slot]?.length && !madeValue.has(slot)) ||
          props?.id != null ||
          props?.value != null
        ) {
          return undefined
        }
        const before = placed.get(slot) ?? 0
        placed.set(slot, before + 1)
        model.core.recording?.placed.push(slot)
        return before === 0 ? undefined : `~${before}`
      }

      // The props each part got in this render. Asking whether a part is
      // present, or for its state, after it rendered starts from them, so
      // the ask doesn't hand the part fewer props than it renders with.
      const rendered = new Map<string, Record<string, unknown> | undefined>()
      const asked = (slot: string, props?: Record<string, unknown>) => {
        const before = rendered.get(renderedKey(slot, props))
        return before ? { ...before, ...props } : props
      }

      // A repeated part's props with an id from its `keyBy` prop, so each
      // one is its own part, as the other adapters key them.
      const keyed = (slot: string, props?: Record<string, unknown>) => {
        const by = options.keyBy?.[slot]
        if (!by || !props || props.id != null) {
          return props
        }
        const id =
          typeof by === "function"
            ? by(props, instance)
            : props[by] == null
              ? undefined
              : String(props[by])
        return id === undefined ? props : { ...props, id }
      }

      const read =
        (present: boolean) =>
        (slot: string, given?: Record<string, unknown>) => {
          const props = keyed(slot, given)
          const part = partOf(slot, asked(slot, props))
          const answer = present ? isPresent(part) : partState(part)
          const ask: Ask = { props: part.props, present, last: answer }
          const watch = watchPart(model.core, part)
          watch.asks.push(ask)
          record(model.core, part, watch, { ask })
          return present ? answer : tracked(ask, answer)
        }
      // Builds a `lazy` piece again only when what it read changed. When only
      // the pieces inside it did, it takes their new nodes without running.
      const lazyNode = (
        core: Core,
        key: unknown,
        h: unknown,
        fn: (h: unknown, parts: unknown, ...args: unknown[]) => unknown,
        args: ReadonlyArray<unknown>
      ) => {
        const before = core.lazies.get(key)
        // A piece whose pieces' nodes it couldn't find builds again.
        let refreshing = false
        if (
          before &&
          before.round !== core.round &&
          before.fn === fn &&
          before.args.length === args.length &&
          before.args.every((arg, index) => arg === args[index]) &&
          (before.used.version === undefined ||
            before.used.version === renderVersion(instance)) &&
          [...before.used.parts].every(
            ([part, use]) =>
              core.watched.get(part) === use.watch &&
              use.watch.stamp === use.stamp
          )
        ) {
          const used = before.used
          for (const [part, use] of used.parts) {
            const watch = watchPart(core, part)
            watch.rendered ||= use.rendered
            watch.asks.push(...use.asks)
          }
          for (const [renderKey, props] of used.rendered) {
            rendered.set(renderKey, props)
          }
          for (const slot of used.placed) {
            placed.set(slot, (placed.get(slot) ?? 0) + 1)
          }
          before.round = core.round
          const outer = core.recording
          const inner: Recording["inner"] = []
          core.recording = { ...used, inner }
          try {
            for (const piece of used.inner) {
              inner.push({
                ...piece,
                node: lazyNode(
                  core,
                  piece.args.length === 0 ? piece.fn : piece.args[0],
                  h,
                  piece.fn as never,
                  piece.args
                ),
              })
            }
          } finally {
            core.recording = outer
          }
          let node = before.node
          for (let index = 0; index < inner.length; index++) {
            const was = used.inner[index]!.node
            const now = inner[index]!.node
            if (was !== now) {
              node = node === undefined ? undefined : swapNode(node, was, now)
            }
          }
          if (node !== undefined) {
            before.node = node
            before.used = { ...used, inner }
            return node
          }
          // The build below takes its places again.
          for (const slot of used.placed) {
            placed.set(slot, placed.get(slot)! - 1)
          }
          refreshing = true
        }
        const outer = core.recording
        const used: Recording = {
          parts: new Map(),
          rendered: [],
          placed: [],
          version: undefined,
          inner: [],
        }
        core.recording = used
        let node: unknown
        try {
          node = View.toNode(fn(h, parts, ...args) as View.Content<never>)
        } finally {
          core.recording = outer
        }
        if (!before || before.round !== core.round || refreshing) {
          core.lazies.set(key, { fn, args, node, round: core.round, used })
        }
        return node
      }
      const parts: Record<string, unknown> = {
        instance,
        get api() {
          return instance.api
        },
        get state() {
          const core = model.core
          if (!core.whole) {
            core.whole = core.emit ? listenWhole(core, instance) : true
          }
          if (core.recording) {
            core.recording.version = renderVersion(instance)
          }
          return instance.get()
        },
        present: read(true),
        stateOf: read(false),
        lazy: (
          h: unknown,
          fn: (h: unknown, parts: unknown, ...args: unknown[]) => unknown,
          ...args: unknown[]
        ) => {
          const core = model.core
          const key = args.length === 0 ? fn : args[0]
          const outer = core.recording
          const node = lazyNode(core, key, h, fn, args)
          outer?.inner.push({ fn, args, node })
          return node
        },
      }
      for (const slot in tags) {
        parts[camel(slot)] = p.part(
          (builder, given?: Record<string, unknown>) => {
            const props = keyed(slot, given)
            rendered.set(renderedKey(slot, props), props)
            model.core.recording?.rendered.push([
              renderedKey(slot, props),
              props,
            ])
            const part = partOf(slot, props, placeOf(slot, props))
            const watch = watchPart(model.core, part)
            watch.rendered = true
            record(model.core, part, watch, { rendered: true })
            // Elements that share a part, like a rating's stars, each keep
            // the props they rendered with.
            const own = part.props
            const native = options.native?.[slot]
            const yielded = options.yieldTo?.[slot]
            const content = options.serverContent?.[slot]
            const text = options.textValue?.includes(slot)
            const shown = {} as Shown
            return builder
              .forward((node) => {
                const author = node.elementAttrs
                takeOwnId(part, author.id)
                const given =
                  native && nativeAttrs(author, native(own, p.props, node.tag))
                const attrs: Record<string, string | undefined> = {
                  ...given,
                  ...mergeAttrs(author, partAttrs(part, own), yielded),
                }
                // A button-like part's `type="button"` stays off an element
                // that takes none, like a link, on the server too, which
                // keeps the type its author gave it.
                if (isButtonType(attrs.type) && !takesButtonType(node.tag)) {
                  attrs.type =
                    author.type == null ? undefined : String(author.type)
                }
                const value = text ? p.props.value : undefined
                const start =
                  text && value === undefined && author.value == null
                    ? (p.props.defaultValue as string | undefined)
                    : undefined
                if (start !== undefined) {
                  attrs.value = start
                }
                shown.author = author
                // The value it starts from stays its default as its part changes.
                shown.native =
                  start === undefined ? given : { ...given, value: start }
                shown.props = own
                shown.yielded = yielded
                shown.attrs = { ...author, ...attrs }
                const style = (shown.style = handStyle(
                  part,
                  renderedKey(slot, props),
                  attrs
                ))
                if (!content) {
                  const filled = withStyle(withText(node, attrs), style)
                  return value === undefined
                    ? filled
                    : filled.prop("value", value)
                }
                if (typeof document === "undefined") {
                  const filled = node.attrs(attrs) as unknown as {
                    children: (content: View.Content<never>) => typeof node
                  }
                  return filled.children(content(instance))
                }
                keepServed(attrs.id)
                return withStyle(node.attrs(attrs), style)
              })
              .forward((node) => (ownKey.has(slot) ? node.key(slot) : node))
              .onMount(BindPart({ part, shown }))
          }
        )
      }
      return parts as Parts<P, Tags>
    },
  })
  return Object.assign(component, {
    with: withFeatures,
  }) as unknown as PartsComponentWith<P, Tags, Optional>
}

// What a connected component holds: the controller it reads, and whether it
// runs in a page, since a controller finds its instance only there.
class Connection {
  controller: object | undefined = undefined
  // An instance given directly, as a token input gives its tokens' parts.
  instance: PrimitiveInstance | undefined = undefined
  mounted = false
}

const ConnectionSlot = Schema.Null.pipe(
  Schema.decodeTo(
    Schema.declare(
      (value): value is Connection => value instanceof Connection,
      {
        identifier: "UiSdk.Connection",
      }
    ),
    SchemaTransformation.transform({
      decode: () => new Connection(),
      encode: () => null,
    })
  )
)

const ConnectionModel = Schema.Struct({
  version: Schema.Number,
  connection: ConnectionSlot,
})

const ConnectionMessage = UiSchema.TaggedEnum({
  // The controller's instance changed, or something it renders did.
  Rendered: { version: Schema.Number },
})
type ConnectionMessage = typeof ConnectionMessage.Type

/**
 * What the `view` closure of a component `createConnected` made gets: the
 * instance its controller drives, once it runs in the page, and a part for
 * each slot named in `tags`, bound to that instance. Until then, each part
 * renders the element's own attributes, `fallback`, like a plain button.
 * @experimental
 */
type ConnectedParts<
  P extends Primitive,
  Tags extends { [S in SlotName<P>]?: Readonly<Record<string, string>> },
> = {
  /** The instance the controller drives, undefined until it runs in the page. */
  readonly instance: ReturnType<P> | undefined
  /** A slot's state, undefined until the instance runs in the page. */
  stateOf: <S extends SlotName<P>>(
    slot: S,
    props?: PropsOf<P, S>
  ) => StateOf<P, S> | undefined
} & {
  readonly [S in keyof Tags & SlotName<P> as Camel<S & string>]: View.Part<
    string,
    PartArgs<PropsOf<P, S>>
  >
}

/**
 * The headless component `createConnected` makes: its prop is the controller.
 * @experimental
 */
type ConnectedComponent<
  P extends Primitive,
  Tags extends { [S in SlotName<P>]?: Readonly<Record<string, string>> },
> = Component.Headless<
  { readonly controller: object },
  never,
  ConnectedParts<P, Tags>,
  never,
  never,
  never
>

/**
 * Parts of a primitive that render outside its component and find it through
 * its controller, like a trigger in a table row that opens a popover
 * elsewhere. `tags` maps each slot to the attributes its element has until
 * the component mounts, like `{ type: "button" }` for a trigger. Parts bind
 * once the component runs in the page, so the server and the first client
 * render show the unbound element and hydration matches.
 *
 * @example
 * const PopoverConnected = createConnected(popover, { trigger: { type: "button" } })
 * @experimental
 */
function createConnected<
  P extends Primitive,
  const Tags extends {
    [S in SlotName<P>]?: Readonly<Record<string, string>>
  },
>(
  primitive: P,
  tags: Tags,
  options: {
    /** Features whose slots these parts render, used before each one renders. */
    readonly features?: ReadonlyArray<Feature>
  } = {}
) {
  const base = schemaOf(primitive)
  const schema = {
    slots: Object.assign(
      {},
      base.slots,
      ...(options.features ?? []).map((feature) =>
        Object.fromEntries(
          Object.entries(feature.slots).map(([slot, definition]) => [
            slot,
            (definition as { props?: Record<string, PropSpec> }).props ?? {},
          ])
        )
      )
    ) as Record<string, Record<string, PropSpec>>,
  }
  // A part outside the component may be the first of its feature to render,
  // like a tooltip's shortcut beside its trigger.
  const featureOf = new Map<string, Feature>(
    (options.features ?? []).flatMap((feature) =>
      Object.keys(feature.slots).map((slot) => [slot, feature] as const)
    )
  )
  const ids = Object.fromEntries(
    Object.entries(schema.slots).map(([slot, props]) => [
      slot,
      Object.keys(props).filter((prop) => kindOf(props[prop]) === "id"),
    ])
  )
  return Html.component({
    name: `${pascal(primitive.name)}Connected`,
    props: Opaque,
    model: ConnectionModel,
    message: ConnectionMessage,
  }).make({
    init: () => ({ version: 0, connection: new Connection() }),
    update: ($, message) =>
      message.version === $.model.version
        ? $.model
        : $.evolve({ version: message.version }),
    subscriptions: ({ model }) => [
      Subscription.direct<Connection, ConnectionMessage>(
        "ui-sdk-connected",
        undefined,
        model.connection,
        (_context, { emit }) => {
          const connection = model.connection
          const given = connection.instance
          if (given) {
            let version = 0
            connection.mounted = true
            const unsubscribe = given.subscribe(() =>
              emit(ConnectionMessage.Rendered({ version: ++version }))
            )
            emit(ConnectionMessage.Rendered({ version: ++version }))
            return () => {
              connection.mounted = false
              unsubscribe()
            }
          }
          const controller = connection.controller
          if (!controller) {
            return () => {}
          }
          const entry = entryOf(controller)
          let version = 0
          let unsubscribe: (() => void) | undefined
          const rendered = () =>
            emit(ConnectionMessage.Rendered({ version: ++version }))
          const watch = () => {
            unsubscribe?.()
            unsubscribe = entry.instance?.subscribe(rendered)
            rendered()
          }
          connection.mounted = true
          entry.watchers.add(watch)
          watch()
          return () => {
            connection.mounted = false
            entry.watchers.delete(watch)
            unsubscribe?.()
          }
        }
      ),
    ],
    parts: (p, model) => {
      const connection = model.connection
      const given = p.props as {
        controller?: object
        instance?: PrimitiveInstance
      }
      connection.controller = given.controller
      connection.instance = given.instance
      const instance = !connection.mounted
        ? undefined
        : (given.instance ??
          (connection.controller
            ? controlled.get(connection.controller)?.instance
            : undefined))
      const partOf = (slot: string, given?: Record<string, unknown>) => {
        const props: Record<string, unknown> = { ...given }
        for (const prop of ids[slot] ?? []) {
          if (props[prop] === undefined) {
            props[prop] = p.id(slot)
          }
        }
        const feature = featureOf.get(slot)
        if (feature) {
          instance!.use(feature)
        }
        return instance!.part(slot, props as never)
      }
      // The props each part got in this render. Asking whether a part is
      // present, or for its state, after it rendered starts from them, so
      // the ask doesn't hand the part fewer props than it renders with.
      const rendered = new Map<string, Record<string, unknown> | undefined>()
      const asked = (slot: string, props?: Record<string, unknown>) => {
        const before = rendered.get(renderedKey(slot, props))
        return before ? { ...before, ...props } : props
      }

      const parts: Record<string, unknown> = {
        instance,
        stateOf: (slot: string, props?: Record<string, unknown>) =>
          instance ? partState(partOf(slot, asked(slot, props))) : undefined,
      }
      for (const slot in tags) {
        const fallback = tags[slot] as Record<string, string>
        parts[camel(slot)] = p.part(
          (builder, props?: Record<string, unknown>) => {
            if (!instance) {
              return builder.forward((node) =>
                node.attrs(
                  Object.fromEntries(
                    Object.entries(fallback).filter(
                      ([name]) => node.elementAttrs[name] == null
                    )
                  )
                )
              )
            }
            rendered.set(renderedKey(slot, props), props)
            const part = partOf(slot, props)
            const own = part.props
            const shown = {} as Shown
            return builder
              .forward((node) => {
                const author = node.elementAttrs
                takeOwnId(part, author.id)
                const attrs = mergeAttrs(author, partAttrs(part, own))
                shown.author = author
                shown.native = undefined
                shown.props = own
                shown.attrs = { ...author, ...attrs }
                shown.style = handStyle(part, renderedKey(slot, props), attrs)
                return withStyle(node.attrs(attrs), shown.style)
              })
              .onMount(BindPart({ part, shown }))
          }
        )
      }
      return parts as ConnectedParts<P, Tags>
    },
  }) as unknown as ConnectedComponent<P, Tags>
}

/**
 * A wrapper that groups nodes without a box or a role of its own, for a view
 * that has to return one node, like a submenu's trigger and its content. The
 * nodes in it stay the items of the list around it, so a menu's items keep
 * their position and count.
 *
 * @example
 * ```ts
 * Menu(h, {
 *   props: { parent: menu.api },
 *   view: (sub) =>
 *     contents(h).children(
 *       sub.trigger(h.div).children("Share"),
 *       sub.present("content") ? sub.content(h.div).children(items) : null
 *     ),
 * })
 * ```
 * @experimental
 */
function contents<
  Div extends {
    style(style: { readonly display: string }): Div
    prop(name: string, value: unknown): Div
  },
>(h: {
  readonly div: {
    attrs(attributes: Readonly<Record<string, string | undefined>>): Div
  }
}) {
  const div = h.div.attrs({ role: "none" })
  // The property in the browser, as a part's style, which a policy without
  // `style-src-attr` allows. The server can only write the attribute.
  return typeof document === "undefined"
    ? div.style({ display: "contents" })
    : div.prop("style", "display:contents")
}

export {
  type ConnectedComponent,
  type ConnectedParts,
  contents,
  controlAttrs,
  createConnected,
  createParts,
  type Parts,
  type PartsOf,
  type PartsComponent,
  type PartsComponentWith,
  type PartsEvents,
  type PartsOptions,
  type WithOptions,
  pascal,
}
