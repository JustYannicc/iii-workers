// The registry the agent bridge and `observe` share: every component on the
// page with a ref that stays stable while it's there, its accessible name and
// row text read from its elements, and every change that goes through, settled
// or step by step, once either entry installs it on the kernel's `watchers`.
import type { AgentComponent } from "../agent/agent"
import { fieldOf } from "../../foundation/forms/field-root"
import { commitFrom } from "../../foundation/kernel/change"
import {
  byAgent,
  callerSource,
  type ChangeSource,
} from "../../foundation/kernel/details"
import type {
  AgentSurface,
  Part,
  PrimitiveInstance,
  PropSpec,
} from "../../foundation/kernel/primitive-types"
import { sameValue } from "../../foundation/kernel/store"
import { watchEarlier, watchers } from "../../foundation/kernel/watchers"
import { labelElements } from "../../foundation/text/labels"
import {
  checkMarks,
  isOffLimits,
  isSecret,
  nameOf,
  textOf,
  unread,
} from "./marks"

/**
 * A change a person or an agent made to a component, as `observe` and `agent.subscribe` report it.
 * @stable
 */
type ObservedChange = {
  /** The component's ref, the same as in the agent's `snapshot`, like `"c4"`. */
  ref: string
  /** The component, like `"select"`. */
  component: string
  /** The instance's id. */
  id: string
  /** Its accessible name, from its label or its element. */
  label?: string
  /** Other text on its row, like the name beside a member's menu. */
  row?: string
  /** What changed, like `"value"` or `"open"`. */
  key: string
  /** The new value. `"[redacted]"` for a password, card or one-time-code field, or one inside `data-agent-secret`. */
  value: unknown
  /**
   * The value before the change, redacted the same way, so a log can undo it.
   * For a change a commit settles, like a slider's drag, the value before the
   * interaction began.
   */
  previous: unknown
  /** Why it changed, like `"item-press"` or `"escape-key"`. A settled change has its commit's. */
  reason: string
  /** Who changed it: `"mouse"`, `"touch"`, `"pen"`, `"keyboard"`, `"virtual"`, `"programmatic"` or `"agent"`. */
  source: ChangeSource
}

type Entry = {
  ref: string
  // The instance's id, which the kernel's changes carry.
  id: string
  // What named it on screen when last seen, `component|label|row`, so a component that comes back keeps its ref.
  key?: string
  label?: string
  row?: string
  // The labelled regions around it, outermost first, like a tab's panel and an accordion's section in it.
  sections?: string[]
  // Its place among the components on the page when an agent last listed them.
  listed?: number
  // Whether an agent has had it on the page. One hidden all along, like a
  // field in a dialog nobody opened, isn't kept once it leaves.
  shown?: boolean
  // Its state when an agent last had it on the page.
  seen?: object
  // A password, card or one-time code, or a field inside `data-agent-secret`,
  // whose value is redacted and isn't kept once it leaves the page.
  secret?: boolean
  // Inside `data-agent-hidden`, or a hidden input: the agent never sees it, and it
  // isn't kept once it leaves the page. The app's own `observe` still hears it.
  offLimits?: boolean
  component: string
  // What its primitive's `agent` key declares.
  agent: AgentSurface | undefined
  // Its primitive's options by kind, which an agent's arguments are checked against.
  options: Record<string, PropSpec> | undefined
  controlled: string[] | undefined
  // The keys an interaction changes in steps and then commits, like a slider's `value`.
  commits: string[] | undefined
  // Each of those keys' value before the steps not yet committed, by key.
  started: Map<string, unknown>
  // Weak, so an instance a framework made and never mounted, like a render
  // React discarded, can still be collected.
  instance: WeakRef<PrimitiveInstance>
}
type Bound = Part & { el: HTMLElement }

const entries = new Map<string, Entry>()
// The same entries by instance id, for the changes the kernel reports.
const byId = new Map<string, Entry>()
// Refs of components that left, by key, for the same components when they come
// back, like a tab's fields. Components that leave together, with none made
// between them, like a tab's twins with the same label, queue in the order
// they left, so they take back their own refs; a later departure replaces an
// earlier one. `at` is the instance count when they left. The most recent
// `retiredLimit` keys, for a page that swaps many components in and out.
const retired = new Map<string, { at: number; refs: string[] }>()
const retiredLimit = 500
// What those components showed when they left, so an agent can check a closed tab without opening it.
const offPage = new Map<string, AgentComponent>()
// The regions each of those was in, for telling look-alikes apart.
const placeOf = new WeakMap<AgentComponent, string[]>()
const leftFrom = new WeakMap<AgentComponent, number>()
const partsOf = new WeakMap<PrimitiveInstance, ReadonlyMap<string, Part>>()
const optionsOf = new WeakMap<PrimitiveInstance, () => object>()
// The key of each component whose change the app canceled in the agent's step.
const canceled = new Map<string, string>()
// What an agent's step changed on a key its component commits, like a
// slider's value, with no commit since, and the value before the step.
type Uncommitted = Map<string, { details: Details; from: unknown }>
const uncommitted = new Map<Entry, Uncommitted>()
let count = 0
type Listener = (change: ObservedChange, parts: Bound[]) => void
// Every listener, and whether it hears each step (`live`) rather than settled changes.
const listeners = new Map<Listener, boolean>()

function watch(
  instance: PrimitiveInstance,
  parts: ReadonlyMap<string, Part>,
  {
    controlled,
    commits,
    agent,
    options,
  }: Parameters<NonNullable<typeof watchers.add>>[2],
  live: () => object
) {
  const entry: Entry = {
    ref: `c${++count}`,
    id: instance.id,
    component: instance.name,
    agent,
    options,
    controlled,
    commits,
    started: new Map(),
    instance: new WeakRef(instance),
    secret: agent?.secret,
  }
  entries.set(entry.ref, entry)
  byId.set(entry.id, entry)
  partsOf.set(instance, parts)
  optionsOf.set(instance, live)
  return () => retire(entry)
}

function retire(entry: Entry) {
  if (entries.get(entry.ref) !== entry) {
    return
  }
  entries.delete(entry.ref)
  if (byId.get(entry.id) === entry) {
    byId.delete(entry.id)
  }
  if (!entry.key || !entry.shown || entry.secret || entry.offLimits) {
    return
  }
  const queued = retired.get(entry.key)
  if (queued?.at === count) {
    queued.refs.push(entry.ref)
  } else {
    // Deleted first, so the key moves to the newest end.
    retired.delete(entry.key)
    retired.set(entry.key, { at: count, refs: [entry.ref] })
    if (retired.size > retiredLimit) {
      retired.delete(retired.keys().next().value!)
    }
  }
  keepOffPage(entry)
}

// Lists a component that left the page, or hid in a closed popup's content
// the web keeps in the page, with the state it had.
function keepOffPage(entry: Entry, seen = entry.instance.deref()?.get()) {
  if (
    !entry.key ||
    !entry.shown ||
    entry.secret ||
    entry.offLimits ||
    offPage.has(entry.ref)
  ) {
    return
  }
  // Values and checks are worth keeping. A closed menu's `open: false` isn't.
  const state = seen as Record<string, unknown> | undefined
  const keys = stateKeys(entry, state ?? {}).filter((key) => key !== "open")
  if (!state || !keys.length) {
    return
  }
  const last: AgentComponent = {
    ref: entry.ref,
    component: entry.component,
    offPage: true,
    actions: [],
  }
  if (entry.label) {
    last.label = entry.label
  }
  if (entry.row) {
    last.row = entry.row
  }
  for (const key of keys) {
    if (key === "value" || state[key] !== "") {
      last[key] = state[key] ?? null
    }
  }
  if (entry.sections) {
    placeOf.set(last, entry.sections)
  }
  if (entry.listed !== undefined) {
    leftFrom.set(last, entry.listed)
  }
  offPage.delete(entry.ref)
  offPage.set(entry.ref, last)
  // The most recent 50, for a page that swaps many components in and out.
  if (offPage.size > 50) {
    offPage.delete(offPage.keys().next().value!)
  }
}

// Fields a browser tool stops seeing when they close, so the bridge doesn't keep them either.
const secret =
  /\b(password|current-password|new-password|one-time-code|cc-[a-z-]+)\b/i

const secretControl = (el: Element) =>
  secret.test(`${el.getAttribute("type")} ${el.getAttribute("autocomplete")}`)

// A field's error text describes its control, so a secret control keeps it
// secret too, even where the control isn't one of the field's parts, like a
// web component's input or a password input whose text shows.
function holdsSecret(field: Entry, parts: Bound[]) {
  const root = parts.find((part) => part.slot === "root")?.el
  const own = (el: Element) => fieldOf(el) === root
  if (!root) {
    return false
  }
  if (
    Array.from(root.querySelectorAll("input, textarea, select")).some(
      (el) => own(el) && (secretControl(el) || isSecret([el]))
    )
  ) {
    return true
  }
  for (const other of entries.values()) {
    const instance = other !== field && other.secret && other.instance.deref()
    const parts = instance ? partsOf.get(instance)?.values() : undefined
    for (const { el } of parts ?? []) {
      if (el && root.contains(el) && own(el)) {
        return true
      }
    }
  }
  return false
}

const stateKeys = (entry: Entry, state: Record<string, unknown>) =>
  entry.controlled ?? ["open", "value", "checked"].filter((key) => key in state)

// The api method that sets a state key, like `setOpen` for `open`.
const setterOf = (key: string) => `set${key[0].toUpperCase()}${key.slice(1)}`

function guard(entry: Entry, parts: Bound[]) {
  const elements = parts.map((part) => part.el)
  entry.secret ||=
    isSecret(elements) ||
    parts.some(({ el }) => secretControl(el)) ||
    (entry.component === "field" && holdsSecret(entry, parts))
  // A region can turn off-limits and back, like a panel an app locks while it's busy.
  // A hidden input holds what the page keeps from people, like a token.
  entry.offLimits =
    isOffLimits(elements) ||
    elements.every((el) => (el as HTMLInputElement).type === "hidden")
}

const closedPopup = '[data-slot$="-content"][hidden]'

// A component in a closed web popup keeps the name, row and state it had when
// it closed, like one React unmounts, and only its guards stay current.
function refresh(entry: Entry, parts: Bound[]) {
  const closed =
    !!entry.shown &&
    parts.length > 0 &&
    parts.every((part) => part.el.closest(closedPopup))
  if (closed) {
    guard(entry, parts)
  } else if (parts.length) {
    remember(entry, parts)
  }
  return closed
}

// A change a person makes before a popup closes is part of the state its
// fields close with, though an agent may not look in between.
function keepSeen(entry: Entry) {
  const instance = entry.instance.deref()
  const parts = instance ? bound(instance) : []
  if (!parts.every((part) => part.el.closest(closedPopup))) {
    entry.seen = instance!.get()
  }
}

// Keeps the component's key current, and the first time it's seen gives it
// the ref it had before it left the page, when one with its key did.
function remember(entry: Entry, parts: Bound[]) {
  const first = !entry.key
  const elements = parts.map((part) => part.el)
  checkMarks(elements)
  // A name given through one keyed part, like a resizable's handle, can't be
  // read while every part is hidden, as in a closed tab: the last one stays.
  const hidden = parts.every((part) => part.el.closest("[hidden]"))
  entry.label =
    componentLabel(parts, entry) ?? (hidden ? entry.label : undefined)
  entry.row = rowOf(parts)
  guard(entry, parts)
  entry.sections = sectionsOf(parts)
  // A fresh one can't be named yet, so it claims a ref once it shows.
  if (first && hidden && entry.label === undefined) {
    return
  }
  entry.key = `${entry.component}|${entry.label}|${entry.row}|${entry.sections.join(">")}`
  if (!first) {
    return
  }
  const queue = retired.get(entry.key)?.refs
  const ref = queue?.shift()
  if (!ref) {
    return
  }
  if (!queue!.length) {
    retired.delete(entry.key)
  }
  offPage.delete(ref)
  entries.delete(entry.ref)
  entry.ref = ref
  entries.set(ref, entry)
}

// The map can hold parts out of the kernel's order, like a trigger menu's
// input made again after its list.
function bound(instance: PrimitiveInstance) {
  return (
    [...(partsOf.get(instance)?.values() ?? [])] as (Part & { rank?: number })[]
  )
    .filter((part) => part.el?.isConnected)
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0)) as Bound[]
}

// The parts every step on a component touches: the ones with no key, and
// one alone in its slot with a key of its own that no value gave it, like
// the id the web adapter gives a collapsible's trigger.
function ownParts<Each extends Pick<Bound, "key" | "slot" | "props">>(
  parts: Each[]
) {
  return parts.filter(
    (part) =>
      !part.key ||
      (part.props?.value == null &&
        parts.every(
          (other) =>
            other === part ||
            (other.slot !== part.slot && other.key !== part.key)
        ))
  )
}

// A web field's control binds its own component's parts, not the field's,
// so the field finds it. A trigger menu's editor isn't one of its parts either.
function fieldInput(entry: Entry | undefined) {
  const component = entry?.component
  const api =
    component === "field" || component === "trigger-menu"
      ? (entry?.instance.deref()?.api as
          | {
              control?: () => HTMLElement | undefined
              internal?: {
                editor?: () => { element?: HTMLElement } | undefined
              }
            }
          | undefined)
      : undefined
  const control =
    component === "field"
      ? api?.control?.()
      : api?.internal?.editor?.()?.element
  return control?.matches("input, textarea") && !isOffLimits([control])
    ? control
    : undefined
}

// A closed popup's content stays in the web page, hidden. While any part of
// the component shows, like its trigger, the hidden ones don't name or describe it.
function shownParts(parts: Bound[]) {
  const shown = parts.filter((part) => !part.el.closest("[hidden]"))
  return shown.length ? shown : parts
}

// The hidden parts name it only when the shown ones can't, like a dialog
// opened from a trigger on every row, which its title names.
function componentLabel(all: Bound[], entry?: Entry) {
  const shown = shownParts(all)
  return (
    labelOf(shown, entry) ?? (shown === all ? undefined : labelOf(all, entry))
  )
}

function labelOf(parts: Bound[], entry?: Entry) {
  const keyless = (slot: string) =>
    parts.find((part) => part.slot === slot && !part.key)?.el
  // Not when the slot has many keys: an accordion's first trigger names its
  // item, not the accordion. A dialog's one trigger does name it, and so does
  // a label the web adapter keys by its element.
  const first = (slot: string) => {
    const found = parts.filter((part) => part.slot === slot)
    return new Set(found.map((part) => part.key)).size === 1
      ? found[0].el
      : found.find((part) => !part.key)?.el
  }
  // An item's label, like a tree's only one, names the item, not what holds it.
  const ownLabel = () => {
    const el = first("label")
    const key = parts.find((part) => part.el === el)?.key
    return parts.some((part) => part.slot === "item" && part.key === key)
      ? undefined
      : el
  }
  const text = (el: Element | undefined) =>
    (el && textOf(el).slice(0, 80)) || undefined
  const label = text(ownLabel())
  if (label) {
    return label
  }
  // A group's own element names it before its items do.
  const group = keyless("group") ?? keyless("root")
  const name = group && nameOf(group)
  if (name) {
    return name
  }
  // Then its field's name, like a date picker's input labelled "Due date",
  // before a heading that changes and a step button. Not a search field in its
  // popup, which comes and goes, but one a sheet moved there with no trigger.
  const input =
    parts.find(
      (part) =>
        part.slot === "input" ||
        (part.slot === "control" && part.el.matches("input, textarea"))
    )?.el ?? fieldInput(entry)
  const popup = parts.find((part) => part.slot === "content")?.el
  const header = parts.find((part) => part.slot === "header")?.el
  const trigger = parts.some((part) => part.slot === "trigger")
  const opens = trigger || parts.some((part) => part.slot === "context-trigger")
  const field =
    input &&
    (!popup?.contains(input) || (!trigger && header?.contains(input))) &&
    nameOf(input)
  if (field) {
    return field
  }
  // Then what names it on screen: a title, a heading, a trigger or the button it is.
  const root = keyless("root")
  const button =
    root &&
    (root.tagName === "BUTTON" || root.getAttribute("role") === "button")
      ? root
      : undefined
  const named = (el: Element | undefined) => (el && nameOf(el)) || text(el)
  const shown =
    named(first("title")) ??
    named(first("heading")) ??
    named(first("trigger")) ??
    named(button)
  if (shown) {
    return shown
  }
  // Then any part's own name, keyless first, so an accordion isn't named by
  // its first item, but a slider is by its one thumb. Next, a shown part alone
  // in its slot, keyed alone or with the part around it: the web adapter keys every part.
  const keys = new Set(parts.map((part) => part.key).filter(Boolean))
  const keyed = keys.size === 1 ? parts.filter((part) => part.key) : []
  const sole = parts.filter(
    (part) =>
      part.key &&
      !part.slot.startsWith("group") &&
      !part.el.closest("[hidden]") &&
      parts.every(
        (other) =>
          other === part ||
          (other.slot !== part.slot &&
            (other.key !== part.key || other.el.contains(part.el)))
      )
  )
  for (const part of [
    ...parts.filter((part) => !part.key),
    // A popup's content names it while hidden too, as React's keyless one does.
    ...parts.filter((part) => opens && part.key && part.el === popup),
    ...sole,
    ...keyed,
  ]) {
    // A part inside the popup, like a dialog's Close, has a name of its own.
    if (popup !== part.el && popup?.contains(part.el)) {
      continue
    }
    const name = nameOf(part.el)
    if (name) {
      return name
    }
  }
}

// A table's header row holds column titles, not a record.
const headerRow = (row: Element) =>
  !!row.closest("thead") ||
  (row.children.length > 0 &&
    [...row.children].every(
      (cell) =>
        cell.localName === "th" || cell.getAttribute("role") === "columnheader"
    ))

const regions =
  "[role=tabpanel], [role=region], [role=group], fieldset, section"

// The names of the labelled regions a component is in, so two with one
// label, like a switch under Email and under Slack, are told apart.
function sectionsOf(parts: Bound[]) {
  const own = new Set<Element>(parts.map((part) => part.el))
  const names: string[] = []
  let region = (
    parts.find((part) => part.slot === "trigger" || part.slot === "root") ??
    parts[0]
  )?.el.parentElement?.closest(regions)
  while (region) {
    const name = !own.has(region) && nameOf(region).slice(0, 80)
    if (name) {
      names.unshift(name)
    }
    region = region.parentElement?.closest(regions)
  }
  return names
}

// The row a component is on, when it's on one that isn't a header's or its own.
function rowElementOf(parts: Bound[]) {
  const around = (part: Bound | undefined) =>
    part?.el?.closest("li, tr, [role=row], [role=listitem]")
  const triggers = parts.filter((part) => part.slot === "trigger")
  // A popup the rows share, like one delete dialog, is on the row it opened
  // from, and on none while closed, so a step naming a row never reaches it.
  let row = around(
    parts.find((part) => part.slot === "trigger" || part.slot === "root") ??
      parts[0]
  )
  if (new Set(triggers.map((part) => part.key)).size > 1) {
    const open = triggers.filter((part) => part.el.hasAttribute("data-open"))
    const rows = new Set((open.length ? open : triggers).map(around))
    row = rows.size === 1 ? [...rows][0] : undefined
  }
  if (!row || headerRow(row) || parts.some((part) => part.el.contains(row))) {
    return
  }
  return row
}

// Text in the component's row that isn't the component's own, its parts' or
// its label's, like the name beside a member's menu, so an agent knows which
// row it is.
function rowOf(parts: Bound[]) {
  const row = rowElementOf(parts)
  if (!row) {
    return
  }
  const own = parts.flatMap(({ el }) => [el, ...labelElements(el)])
  const words: string[] = []
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (
      !own.some((el) => el.contains(node)) &&
      !isOffLimits([node.parentElement!]) &&
      !node.parentElement!.closest(unread) &&
      node.textContent?.trim()
    ) {
      words.push(node.textContent.trim())
    }
  }
  return words.join(" ").slice(0, 200) || undefined
}

type Details = { reason: string; source: ChangeSource }

// A change the kernel reports. Live listeners hear every step. Settled ones
// hear a person's steps on a key the component commits at its commit instead.
// A change no person made, like a value set from code or by an agent, has no
// interaction to commit it, so they hear it now.
function report(
  id: string,
  key: string,
  value: unknown,
  details: Details,
  previous: unknown
) {
  const entry = byId.get(id)
  if (!entry) {
    return
  }
  if (entry.shown) {
    keepSeen(entry)
  }
  const { source } = details
  // An agent restoring a person's undo reports that person, and is still the agent's step.
  const agent = source === "agent" || byAgent()
  if (agent && entry.commits?.includes(key)) {
    const changed: Uncommitted = uncommitted.get(entry) ?? new Map()
    const from = changed.has(key) ? changed.get(key)!.from : previous
    uncommitted.set(entry, changed.set(key, { details, from }))
  }
  if (!listeners.size) {
    return
  }
  const held =
    !!entry.commits?.includes(key) && source !== "programmatic" && !agent
  // A person's first step keeps the value before it. A change no person made
  // between steps is reported now, so the commit starts after it.
  if (entry.started.has(key) !== held) {
    entry.started.set(key, held ? previous : value)
  }
  send(entry, key, value, details, previous, held || undefined)
}

// A commit the kernel reports: one settled change for the steps before it,
// from the value before the first. A commit with no steps held, like one a
// call from code makes, was reported as it changed.
function settle(id: string, key: string, value: unknown, details: Details) {
  const entry = byId.get(id)
  if (entry) {
    uncommitted.get(entry)?.delete(key)
  }
  if (!listeners.size || !entry?.started.has(key)) {
    return
  }
  send(entry, key, value, details, entry.started.get(key), false)
  entry.started.delete(key)
}

// An agent's step is a whole interaction with its component, like a drag that
// ended, so a key it changed there commits as the step ends, unless the value
// is what it was. What a callback changes on another component is code's change.
function commitStep(step?: { entry: Entry; secret: boolean }) {
  const changed = step && uncommitted.get(step.entry)
  uncommitted.clear()
  const instance = step?.entry.instance.deref()
  const options = instance && optionsOf.get(instance)
  if (!changed || !options) {
    return
  }
  const { entry, secret } = step
  const state = instance.get() as Record<string, unknown>
  const commit = commitFrom(
    { id: entry.id, label: entry.component, options },
    callerSource
  )
  let failed: { error: unknown } | undefined
  for (const [key, { details, from }] of changed) {
    const { cancel, canceled, source, ...given } = details as Details & {
      cancel?: unknown
      canceled?: unknown
    }
    if (sameValue(state[key], from)) {
      continue
    }
    try {
      commit(key, state[key], given)
    } catch (error) {
      // What a private field's handler throws can repeat its value.
      failed ??= {
        error:
          secret || entry.secret
            ? new Error(
                `The commit of ${entry.label ?? entry.component} (${entry.ref}) failed: [redacted]`
              )
            : error,
      }
    }
  }
  if (failed) {
    throw failed.error
  }
}

// A change as a record for the listeners it's for, named the way the agent's
// snapshot names the component: live ones for `live` true, settled ones for
// false, and every one when it's undefined.
function send(
  entry: Entry,
  key: string,
  value: unknown,
  details: Details,
  previous: unknown,
  live?: boolean
) {
  const instance = entry.instance.deref()
  if (!instance) {
    return
  }
  const parts = bound(instance)
  refresh(entry, parts)
  const change: ObservedChange = {
    ref: entry.ref,
    component: entry.component,
    id: entry.id,
    key,
    value: entry.secret ? "[redacted]" : value,
    previous: entry.secret ? "[redacted]" : previous,
    reason: details.reason,
    source: details.source,
  }
  if (entry.label) {
    change.label = entry.label
  }
  if (entry.row) {
    change.row = entry.row
  }
  listeners.forEach(
    (hearsSteps, listener) =>
      (live ?? hearsSteps) === hearsSteps && listener(change, parts)
  )
}

/** Starts hearing components as they're made. The agent and `observe` both call it. */
function install() {
  // A server renders each page once and never binds, so nothing would ever
  // leave the registry: every request's components would stay in memory.
  if (typeof document === "undefined") {
    return
  }
  if (watchers.add) {
    return
  }
  watchers.add = watch
  watchers.change = report
  watchers.commit = settle
  watchers.cancel = (id, key, source) => {
    if (source === "agent" || byAgent()) {
      canceled.set(id, key)
    }
  }
  watchEarlier()
}

/**
 * Calls `listener` with every settled change, or with every step when `live`
 * is true, until the returned function runs.
 */
function listen(listener: Listener, live = false) {
  install()
  listeners.set(listener, live)
  return () => {
    listeners.delete(listener)
  }
}

/** The bound elements of the component a ref names, in the order they bound. */
function elementsOf(ref: string) {
  const instance = entries.get(ref)?.instance.deref()
  return instance ? bound(instance).map((part) => part.el) : []
}

export {
  bound,
  type Bound,
  canceled,
  commitStep,
  componentLabel,
  elementsOf,
  entries,
  type Entry,
  install,
  keepOffPage,
  leftFrom,
  listen,
  type ObservedChange,
  offPage,
  ownParts,
  placeOf,
  refresh,
  retire,
  rowElementOf,
  rowOf,
  setterOf,
  shownParts,
  stateKeys,
}
