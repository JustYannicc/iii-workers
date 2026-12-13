// Combobox's state and API: opening and closing, the text and how it filters,
// choosing and removing items, the create option, and what the form asks of it.
import { type AsyncOptionsStatus } from "../../foundation/lists/async-options"
import type {
  ComboboxChangeOptions,
  ComboboxContentProps,
  ComboboxCreateProps,
  ComboboxOpenChangeReason,
  ComboboxOptions,
  ComboboxQueryChangeReason,
  ComboboxValueChangeReason,
} from "./combobox"
import { createComboboxKeyboard } from "./combobox-keyboard"
import { restoreFocus } from "../../foundation/kernel/modality"
import { type FieldName } from "../../foundation/lists/field-name"
import { deriveOpen } from "../../foundation/popups/popup"
import {
  createPopup,
  type PopupState,
} from "../../foundation/popups/create-popup"
import { comboboxPreset } from "../../foundation/popups/popup-presets"
import { normalize } from "../../foundation/text/typeahead"
import {
  flattenData,
  highlightedValue,
  highlightFromCode,
  itemKey,
  type ListData,
  type ListEntry,
} from "../../foundation/lists/listbox"
import {
  createListControl,
  initialListControlState,
  syncListControlState,
} from "../../foundation/lists/listbox-control"
import {
  keepListing,
  type Listing,
} from "../../foundation/lists/listbox-listing"
import { isDisabled } from "../../foundation/lists/listbox-parts"
import {
  announceResults,
  describeList,
  type ListAnnouncement,
  opensIntoList,
} from "../../foundation/lists/listbox-search"
import { announce } from "../../foundation/platform/announce"
import { isSelectAll } from "../../foundation/lists/listbox-keys"
import type { PrimitiveContext } from "../../foundation/kernel/primitive-types"
import { type ItemIcons } from "../../foundation/lists/item-icon"
import { listOf } from "../../foundation/lists/listbox-value"
import { changeSource } from "../../foundation/kernel/input-source"
import { createDetails } from "../../foundation/kernel/details"
import { log } from "../../foundation/kernel/change"
import {
  composingInput,
  endComposition,
} from "../../foundation/lists/composition"
import { watchers } from "../../foundation/kernel/watchers"
import { elements } from "../../foundation/kernel/elements"
import { deriveFromOptions } from "../../foundation/kernel/derive"
import { keepsValueOnReset } from "../../foundation/forms/value"
import { createTouchPress } from "../../foundation/focus/press-keeps-focus"

// The create option's key in the highlight. Never a real item's.
const CREATE = "\u0000create"

type ComboboxState = PopupState & {
  value: unknown
  initial: unknown
  highlighted: string | null
  query: string
  // Typed since the last choice, so the list filters. A single combobox shows
  // its value's label without filtering until the user types.
  dirty: boolean
  composingFrom: string | null
  status: AsyncOptionsStatus
  listed: boolean
  labeled: boolean
  fieldName: FieldName
  // An input sits outside the content, so a trigger beside it can leave the tab order.
  inlineInput: boolean
  // The input was authored outside the content, so it stays a field's control
  // while a sheet holds it in the content's header.
  inputBesideTrigger: boolean
  multiple: boolean
  maxSelected: number | undefined
  disabled: boolean
  readOnly: boolean
  required: boolean
  name: string | undefined
  form: string | undefined
  formDisabled: boolean
  items: ListData<unknown> | undefined
  // A create option's Promise is running, or failed.
  pending: boolean
  error: unknown
  labels: number
  // Counts icons learned from items, so the value's icon shows once its item's icon is known.
  icons: number
  // The page's language, read once the input binds, for a value's labels.
  pageLocale: string | null
  // Counts items mounting, so parts that depend on the list update.
  mounts: number
  // The content has bound and its items have registered, so an empty list is really empty.
  settled: boolean
  // How the list presents while open, decided as it opens.
  presentation: "popover" | "sheet"
  // The list is in the page, hidden, so composed items tell the value its label.
  prepared: boolean
  // Real focus moved into the list for a touch screen reader, instead of aria-activedescendant.
  focusInList: boolean
  // The groups whose label is in the page, so only those are named by it.
  groupLabels: readonly string[]
  // How many chips fit before the rest collapse into an overflow part, or null for all.
  visibleChips: number | null
  // What each item shows from the list as a whole: whether it matches, and
  // whether it's selected or a full selection blocks it.
  listing: Listing
}

// The parts that make up the control around the list. Presses on them don't
// dismiss it, and focus moving among them doesn't close it.
const controlSlots = ["input", "chips", "trigger", "clear", "label"]

// A single combobox's text for its value, on the server too: from `itemToLabel`,
// the items data, the items rendered so far, then the value itself.
function initialQuery(
  options: ComboboxOptions<any, any>,
  value: unknown,
  rendered?: (key: string) => string | undefined
) {
  const first = listOf(value)[0]
  if (first === undefined || options.multiple) {
    return ""
  }
  const toKey = (item: unknown) => itemKey(item, options.itemToValue)
  const key = toKey(first)
  return (
    options.itemToLabel?.(first) ??
    (options.items &&
      flattenData(options.items, toKey).find((entry) => entry.key === key)
        ?.label) ??
    rendered?.(key) ??
    (typeof first === "string" ? first : key)
  )
}

function initialComboboxState(
  options: ComboboxOptions<any, any>
): ComboboxState {
  const base = initialListControlState(options)
  return {
    ...base,
    query:
      options.query ??
      options.defaultQuery ??
      initialQuery(options, base.value),
    dirty: false,
    labeled: false,
    fieldName: null,
    inlineInput: false,
    inputBesideTrigger: false,
    maxSelected: options.maxSelected,
    pending: false,
    error: undefined,
    visibleChips: null,
  }
}

function syncComboboxState(options: ComboboxOptions<any, any>) {
  return {
    ...syncListControlState(options),
    maxSelected: options.maxSelected,
  }
}

// Says that a value was removed, like a chip, which leaves the screen with no other trace.
function announceRemoved(
  label: string,
  announcement:
    ((change: ListAnnouncement) => string | null | undefined) | undefined
) {
  const message = (announcement ?? describeList)({ type: "removed", label })
  if (message) {
    announce(message)
  }
}

function comboboxApiBody(
  context: PrimitiveContext<ComboboxOptions<any, any>, ComboboxState, string>
) {
  const { id, store, options, element } = context
  // A controlled close clears the highlight in the same pass.
  deriveOpen(context, ["highlighted", "focusInList"], (open) =>
    open ? undefined : { highlighted: null, focusInList: false }
  )
  // A value from options shows its label in the same pass, and new items, like
  // ones a request loads or that rename the value, put its label in place of
  // the raw value or the old label the input showed.
  deriveFromOptions(context, ["query"], (synced, state, next) => {
    if (
      state.dirty ||
      next.multiple ||
      next.query !== undefined ||
      committing
    ) {
      return
    }
    if ("value" in synced && synced.value !== state.value) {
      // Items that arrive with the value name it, not the ones they replace.
      const label = initialQuery(next, synced.value, listbox.labelOf)
      if (label === state.query) {
        return
      }
      shownQuery = { from: state.query, to: label }
      return { query: label }
    }
    if (synced.items === state.items) {
      return
    }
    const first = listOf(state.value)[0]
    if (first === undefined) {
      return
    }
    const label = initialQuery(next, first, listbox.labelOf)
    if (
      label !== state.query &&
      (state.query === itemKey(first, next.itemToValue) ||
        state.query ===
          initialQuery({ ...next, items: state.items }, first, listbox.labelOf))
    ) {
      return { query: label }
    }
  })
  // A choice is setting the value, and sets the text itself with its own reason.
  let committing = false
  // The highlight to place once the list has mounted, after an arrow key opened it.
  let pendingHighlight: "first" | "last" | null = null
  // The highlight `autoHighlight` placed last, until anything else moves it.
  let placed: string | null = null
  let settling = false
  let shownQuery: { from: string; to: string } | null = null
  // Counts closes, so an onCreate Promise that settles after the list closed
  // doesn't close it again once it's reopened.
  let session = 0
  // The value deleting the text emptied while the list is open, which Escape brings back.
  let clearedValue: { value: unknown } | null = null

  const inputElement = () => element("input")
  const anchorElement = () => element("chips") ?? element("input")
  const contentElement = () => popup.element() ?? element("content")
  const touchPress = createTouchPress()
  context.onDestroy(touchPress.cancel)
  const editable = () => {
    const state = store.get()
    return !isDisabled(state) && !state.readOnly
  }

  // Whether the list showed `emptyItems` when a composition began. Composing
  // over a value's label filters by nothing, but the list keeps its items.
  let emptyBeforeComposition = false

  // The text the list filters by. A single combobox showing its value's label
  // shows every item until the user types.
  const filterQuery = () => {
    const { query, dirty, multiple, composingFrom } = store.get()
    return composingFrom ?? (multiple || dirty ? query : "")
  }

  const listControl = createListControl<
    ComboboxOptions<any, any>,
    ComboboxState,
    ComboboxValueChangeReason
  >(context, {
    focus: () => (store.get().focusInList ? "real" : "virtual"),
    // While the input is empty, not while it shows the value's label.
    showEmpty: () =>
      store.get().composingFrom === null
        ? !store.get().query.trim()
        : emptyBeforeComposition,
    filter: () => options().filter ?? "contains",
    query: filterQuery,
    contentElement,
    blocked: (entry, selection) => {
      const { multiple, maxSelected } = store.get()
      return (
        !entry.pinned &&
        multiple &&
        maxSelected !== undefined &&
        selection.values().length >= maxSelected &&
        !selection.isSelected(entry.key, entry.value)
      )
    },
    skip: (key) => key.startsWith("\u0000"),
  })
  const { change, toKey, listbox, selection, setValue, needsList } = listControl

  const maxReached = () => {
    const { multiple, maxSelected } = store.get()
    return (
      multiple &&
      maxSelected !== undefined &&
      selection.values().length >= maxSelected
    )
  }
  keepListing(store, listbox, {
    entry: (key, value) =>
      selection.isSelected(key, value) ? "s" : maxReached() ? "f" : "",
    selectedKeys: () =>
      options().isItemEqualToValue || maxReached()
        ? undefined
        : selection.keys(),
    inputs: () => [
      store.get().value,
      store.get().multiple,
      store.get().maxSelected,
    ],
  })
  // What the features the parts register add, like select-all to choosing.
  // Item icons are one: their part creates the icons when it first renders.
  const hooks: {
    choose?: (key: string, event?: Event) => void
    create?: (event?: Event) => void
    createShown?: (state: ComboboxState, props?: ComboboxCreateProps) => boolean
    icons?: ItemIcons
  } = {}

  function ownsElement(target: Node) {
    return controlSlots.some((slot) =>
      elements(context, slot).some(({ el }) => el.contains(target))
    )
  }

  const kit = createPopup(context, {
    preset: comboboxPreset,
    rules: () => ({
      trigger: anchorElement,
      // Focus is in the input already.
      returnFocus: false,
      contains: (target) => ownsElement(target),
      onOpenChange(open, closed) {
        if (open) {
          return
        }
        session++
        pendingHighlight = placed = null
        store.set({ highlighted: null, focusInList: false })
        if (closed) {
          revertQuery(closed.reason as ComboboxOpenChangeReason)
        }
      },
      modalityKeys: () => [inputElement()],
      open({ event, by }, open) {
        if (!editable()) {
          return
        }
        // A touch open never focuses the popup, so the on-screen keyboard stays,
        // unless it opens a sheet, which takes focus so the keyboard stays closed.
        const openedBy =
          by === "touch" && presentation.resolve() !== "sheet"
            ? "pointer"
            : (by ?? "imperative")
        // A touch screen reader's tap on a trigger moves real focus into the list,
        // since it ignores aria-activedescendant. A tap on the input is for typing.
        store.set({
          focusInList: opensIntoList(event) && event?.target !== inputElement(),
        })
        open(openedBy)
      },
      // Unless it left, or a screen reader moved it into the list, which hands it back to the input.
      close(_, close) {
        const inList =
          store.get().focusInList &&
          !!contentElement()?.contains(document.activeElement)
        close()
        const input = inputElement()
        if (inList && input && !store.get().open) {
          restoreFocus(input)
        }
      },
    }),
  })
  const { control, popup } = kit.internal
  const presentation = kit.internal.presentation
  const { show, hide } = control

  function setQuery(
    query: string,
    {
      reason = "imperative",
      event,
      dirty = false,
      composing = false,
    }: {
      reason?: ComboboxQueryChangeReason
      event?: Event
      dirty?: boolean
      composing?: boolean
    } = {}
  ) {
    store.set({ dirty })
    return change("query", query, { reason, event, composing })
  }

  // A label a value from options showed in its own pass is past refusing, so
  // `onQueryChange` hears it, and canceling keeps the text.
  function reportQuery({ from, to }: { from: string; to: string }) {
    const details = createDetails(
      { reason: "imperative" as const, composing: false },
      changeSource("imperative")
    )
    log(context, "query", to, details)
    options().onQueryChange?.(to, details)
    watchers.change?.(id, "query", to, details, from)
  }

  // Sets the value for a choice. The caller sets the text, so the value
  // subscriber below doesn't put the label in with `imperative`.
  function commit(
    value: unknown,
    reason: ComboboxValueChangeReason,
    event?: Event
  ) {
    committing = true
    try {
      return setValue(value, { reason, event })
    } finally {
      committing = false
    }
  }

  function selectedLabel() {
    const value = selection.values()[0]
    return value === undefined ? "" : selection.labelOf(value)
  }

  // Text nobody chose becomes the value, with `allowCustomValue`.
  function commitCustom(reason: ComboboxQueryChangeReason, event?: Event) {
    const query = store.get().query.trim()
    if (!query) {
      return false
    }
    listbox.remember(toKey(query), query, query)
    if (store.get().multiple) {
      if (!selection.isSelected(toKey(query), query) && !maxReached()) {
        setValue([...selection.values(), query], {
          reason: "input-change",
          event,
        })
      }
      if (!options().keepQuery) {
        setQuery("", { reason, event })
      }
      return true
    }
    if (commit(query, "input-change", event)) {
      store.set({ dirty: false })
    } else {
      setQuery(selectedLabel(), { reason, event })
    }
    return true
  }

  // Closing with text nobody chose puts the input back: the value's label, or
  // nothing. With `allowCustomValue`, a single combobox keeps the text as its value.
  function revertQuery(reason: ComboboxOpenChangeReason) {
    const cleared = clearedValue
    clearedValue = null
    const { dirty, multiple } = store.get()
    if (
      !multiple &&
      dirty &&
      options().allowCustomValue &&
      commitCustom(reason)
    ) {
      return
    }
    if (multiple) {
      if (!options().keepQuery && store.get().query) {
        setQuery("", { reason })
      }
      return
    }
    if (!dirty) {
      return
    }
    if (cleared && reason === "escape-key" && !selection.values().length) {
      commit(cleared.value, "escape-key")
    }
    setQuery(selectedLabel(), { reason })
  }

  // What `autoHighlight` highlights: the first match while there's text, an
  // item over a create option, and without text the selected item, or with
  // "always" the first. Undefined when it highlights nothing of its own.
  function autoTarget() {
    const mode = options().autoHighlight
    const list = listbox
      .entries()
      .filter((entry) => !isSelectAll(entry.key) && !entry.disabled)
    const items = list.filter((entry) => !entry.pinned)
    if (filterQuery()) {
      return mode ? ((items[0] ?? list[0])?.key ?? null) : undefined
    }
    if (mode !== "always" && mode !== "selected") {
      return undefined
    }
    const selected = items.find((entry) =>
      selection.isSelected(entry.key, entry.value)
    )
    if (mode === "selected") {
      return selected?.key
    }
    return (selected ?? items[0])?.key ?? null
  }

  // After the text or the list changed. A highlight the user moved stays while
  // its item is there, like through more items loading at the end, and one
  // `autoHighlight` placed follows the list, like async results arriving.
  function settleHighlight(fresh = true) {
    const current = store.get().highlighted
    const kept =
      current !== null &&
      listbox.entries().some((entry) => entry.key === current)
    const target = autoTarget()
    const follows =
      target !== undefined && (fresh || !kept || current === placed)
    const next = follows ? target : kept ? current : null
    settling = true
    try {
      if (next !== current) {
        listbox.highlight(next)
      }
    } finally {
      settling = false
    }
    if (follows) {
      placed = target
    }
  }

  function choose(key: string, event?: Event) {
    if (key === CREATE) {
      return hooks.create?.(event)
    }
    if (isSelectAll(key)) {
      if (editable()) {
        hooks.choose?.(key, event)
      }
      return
    }
    const entry = listbox.find(key)
    const state = store.get()
    if (!entry || listbox.disabled(entry) || !editable()) {
      return
    }
    listbox.remember(key, entry.label, entry.value)
    if (state.multiple) {
      // A canceled choice leaves the text, which is what the user is filtering with.
      if (
        !setValue(selection.toggled(key, entry.value), {
          reason: "item-press",
          event,
        })
      ) {
        return
      }
      if (!options().keepQuery && state.query) {
        setQuery("", { reason: "item-press", event })
      } else {
        store.set({ dirty: false })
      }
      return
    }
    const chosen = commit(entry.value, "item-press", event)
    setQuery(chosen ? entry.label : selectedLabel(), {
      reason: "item-press",
      event,
    })
    hide({ reason: "item-press", event })
  }

  function remove(value: unknown, event?: Event) {
    if (!editable()) {
      return
    }
    // A chip leaves no trace on screen, so screen readers hear it went.
    if (
      setValue(selection.without(toKey(value)), {
        reason: "remove-press",
        event,
      })
    ) {
      announceRemoved(selection.labelOf(value), options().announcement)
    }
  }

  // The item among `candidates` whose label is the text, ignoring case and accents.
  function itemLabelled(query: string, candidates: ListEntry[]) {
    const needle = normalize(query)
    return candidates.find(
      (entry) => !entry.pinned && normalize(entry.label) === needle
    )
  }

  // The user typed: the text filters, the list opens, and an emptied single combobox selects nothing.
  // Text typed before the script ran, in an input that already lost focus,
  // settles as a blur would instead of opening the list.
  function typed(text: string, event?: Event, focused = true) {
    const state = store.get()
    if (!editable()) {
      return
    }
    const input = inputElement() as HTMLInputElement | undefined
    if (store.get().composingFrom === null) {
      emptyBeforeComposition = !store.get().query.trim()
    }
    const composing = composingInput(store, event, filterQuery)
    if (
      !setQuery(text, {
        reason: "input-change",
        event,
        dirty: true,
        composing,
      }) &&
      input &&
      input.value !== store.get().query
    ) {
      // Canceled: the input shows the text it had.
      input.value = store.get().query
    }
    const selected = selection.values()[0]
    // An input in the popup searches instead of showing the value, unless a
    // sheet moved it into its header.
    const searches =
      !!input &&
      !!contentElement()?.contains(input) &&
      !element("header")?.contains(input)
    if (
      !state.multiple &&
      !searches &&
      text === "" &&
      selected !== undefined &&
      setValue(null, { reason: "input-change", event })
    ) {
      clearedValue = { value: selected }
    }
    if (!focused) {
      revertQuery("focus-out")
    } else if (!store.get().open) {
      // Items that mount with the list get the first highlight once they have.
      if (options().autoHighlight && text) {
        pendingHighlight = "first"
      }
      show({ event, by: "keyboard", reason: "input-change" })
    }
    settleHighlight()
  }

  const keyboard = createComboboxKeyboard({
    store,
    listbox,
    selection,
    show,
    hide,
    choose,
    create: (event) => hooks.create?.(event),
    remove,
    itemLabelled,
    commitCustom,
    hasCreate: () => elements(context, "create").length > 0,
    focusInput: () => {
      store.set({ focusInList: false })
      inputElement()?.focus({ preventScroll: true })
    },
    allowCustomValue: () => !!options().allowCustomValue,
    // Chips collapsed into an overflow part can't be reached.
    chips: () =>
      elements(context, "chip").flatMap(({ el }) => (el.hidden ? [] : [el])),
    inputElement,
    highlightOnOpen: (target) => (pendingHighlight = target),
  })

  announceResults({
    store,
    query: filterQuery,
    count: () => listbox.count(),
    loading: () => store.get().status === "loading",
    shown: () => store.get().open,
    silent: () => elements(context, "status").length > 0,
    empty: () => elements(context, "empty").length > 0,
    announcement: () => options().announcement,
  })

  const api = {
    id,
    ...kit,
    getValue: () => store.get().value,
    setValue: (
      value: unknown,
      { reason, event }: ComboboxChangeOptions<ComboboxValueChangeReason> = {}
    ) => setValue(value, { reason, event }),
    clear: ({
      reason = "imperative",
      event,
    }: ComboboxChangeOptions<ComboboxValueChangeReason> = {}) => {
      if (!editable()) {
        return false
      }
      const selected = listOf(store.get().value).length > 0
      // A canceled change keeps the value, and the input keeps its label.
      if (selected && !setValue(selection.empty(), { reason, event })) {
        return false
      }
      clearedValue = null
      const emptied = setQuery("", {
        reason: reason === "clear-press" ? "clear-press" : "imperative",
        event,
      })
      return selected || emptied
    },
    getQuery: () => store.get().query,
    setQuery: (
      query: string,
      {
        reason = "imperative",
        event,
      }: ComboboxChangeOptions<ComboboxQueryChangeReason> = {}
    ) => {
      const changed = setQuery(query, { reason, event, dirty: true })
      settleHighlight()
      return changed
    },
    getHighlighted: () => highlightedValue(listbox, store.get().highlighted),
    highlight: (value: unknown) =>
      store.get().open &&
      highlightFromCode(
        listbox,
        value === null ? null : toKey(value),
        store.get().highlighted
      ),
    focus: () => inputElement()?.focus(),
    // Internal. Used by slots and adapters.
    internal: {
      ...listControl.internal,
      context,
      // Read by the agent bridge, which takes text that isn't an item only with it.
      allowCustomValue: () => !!options().allowCustomValue,
      hooks,
      // The icons of items, once an item icon part registers them.
      get icons() {
        return hooks.icons!
      },
      presentation,
      contentElement,
      touchPress,
      // Renders the items hidden once, so a value learns its label and icon from its item.
      prepare: () => store.get().prepared || store.set({ prepared: true }),
      popup,
      show,
      hide,
      choose,
      remove,
      setQuery,
      itemLabelled,
      session: () => session,
      highlightOnOpen: (target: "first" | "last") =>
        (pendingHighlight = target),
      create: (event?: Event) => hooks.create?.(event),
      createShown: (state: ComboboxState, props?: ComboboxCreateProps) =>
        hooks.createShown?.(state, props) ?? false,
      maxReached,
      typed,
      onInput: (event: Event) =>
        typed((event.target as HTMLInputElement).value, event),
      onCompositionEnd: (event: Event) => {
        const text = (event.target as HTMLInputElement).value
        if (text === store.get().query) {
          endComposition(context, store, "query", text, event)
          settleHighlight()
        } else {
          typed(text, event)
        }
      },
      onInputKeyDown: keyboard.onInputKeyDown,
      onListKeyDown: keyboard.onListKeyDown,
      limit: () => (store.get().multiple ? store.get().maxSelected : undefined),
      matchQuery: filterQuery,
      // The pointer highlights what it moves onto. Touch never does, since a finger scrolling past isn't choosing.
      hover(key: string, event: PointerEvent) {
        if (
          event.pointerType === "touch" ||
          !store.get().open ||
          listbox.isItemDisabled(key)
        ) {
          return
        }
        if (store.get().highlighted !== key) {
          listbox.highlight(key, { event })
        }
      },
      chipsElement: () => element("chips"),
      // The chips in the page, in order.
      chipElements: () => elements(context, "chip").map(({ el }) => el),
      visibleChips: () =>
        elements(context, "chip").flatMap(({ el }) => (el.hidden ? [] : [el])),
      setVisibleChips: (visibleChips: number | null) =>
        store.get().visibleChips !== visibleChips &&
        store.set({ visibleChips }),
      ownsElement,
      inputElement,
      controlElement: inputElement,
      anchorElement,
      filterQuery,
      labelOf: selection.labelOf,
      // Before the items mount, like on the server, the adapter finds the
      // value's labels among its children, and the input shows the label.
      learnLabels(find: Parameters<typeof selection.learn>[0]) {
        if (selection.learn(find)) {
          showArrivedLabel()
        }
      },
      // Where focus goes once the list opens: it stays in the input, unless a
      // screen reader's tap moved it into the list, to the selected item or the first.
      initialFocus() {
        const target = pendingHighlight
        pendingHighlight = null
        if (!store.get().focusInList) {
          const mode = options().autoHighlight
          if (
            mode === "always" ||
            (mode === "selected" && autoTarget() !== undefined)
          ) {
            settleHighlight(false)
          } else if (
            target === "first" &&
            options().autoHighlight &&
            filterQuery()
          ) {
            settleHighlight()
          } else if (target) {
            listbox.move(target)
          }
          // In a sheet the input moved into its header, and loses focus on
          // the way if the sheet showed later. It takes focus back here.
          return store.get().presentation === "sheet"
            ? inputElement()
            : undefined
        }
        const list = listbox
          .entries()
          .filter((entry) => !entry.pinned && !entry.disabled)
        const item =
          list.find((entry) => selection.isSelected(entry.key, entry.value)) ??
          list[0]
        if (!item) {
          return contentElement()
        }
        listbox.highlight(item.key, { focus: false })
        return listbox.element(item.key) ?? contentElement()
      },
      itemProps: (key: string) => context.props<ComboboxItemMeta>("item", key),
      contentProps: (key?: string) =>
        kit.internal.contentProps(key) as ComboboxContentProps,
      reset() {
        if (keepsValueOnReset(options().value, options().defaultValue)) {
          return
        }
        const initial = store.get().initial
        setValue(initial, { reason: "reset" })
        const first = listOf(initial)[0]
        setQuery(
          store.get().multiple || first === undefined
            ? ""
            : selection.labelOf(first),
          {
            reason: "reset",
          }
        )
      },
    },
  }

  // A label that arrives after the value, like from items that mount later,
  // replaces the raw value an uncontrolled input showed.
  function showArrivedLabel() {
    const { value, multiple, dirty, query } = store.get()
    const first = listOf(value)[0]
    if (
      multiple ||
      dirty ||
      first === undefined ||
      options().query !== undefined
    ) {
      return
    }
    const label = selection.labelOf(first)
    if (query === toKey(first) && label !== query) {
      store.set({ query: label })
    }
  }

  let highlighted = store.get().highlighted
  store.subscribe(() => {
    if (store.get().highlighted === highlighted) {
      return
    }
    highlighted = store.get().highlighted
    if (!settling) {
      placed = null
    }
  })

  // Turned on after typing, `autoHighlight` highlights the best match once
  // the options are handed over.
  let autoMode = options().autoHighlight
  context.onOptions((next) => {
    if (next.autoHighlight === autoMode) {
      return
    }
    autoMode = next.autoHighlight
    queueMicrotask(() => {
      if (store.get().open) {
        settleHighlight(false)
      }
    })
  })

  let listed = {
    items: store.get().items,
    mounts: store.get().mounts,
    query: store.get().query,
  }
  store.subscribe(() => {
    const { items, mounts, query } = store.get()
    if (
      items === listed.items &&
      mounts === listed.mounts &&
      query === listed.query
    ) {
      return
    }
    listed = { items, mounts, query }
    // After the options that brought the items or a controlled query are
    // handed over, so the highlight isn't written beside them.
    queueMicrotask(() => {
      if (store.get().open) {
        settleHighlight(false)
      }
    })
  })

  // A value set from outside, like a controller or a controlled prop, shows
  // its label in a single combobox's input, unless the user is typing.
  let previousValue = store.get().value
  let previousLabels = store.get().labels
  store.subscribe(() => {
    const { value, multiple, dirty, labels } = store.get()
    if (labels !== previousLabels) {
      previousLabels = labels
      showArrivedLabel()
    }
    if (value === previousValue) {
      return
    }
    previousValue = value
    // Values whose items never mounted, like from a controller: mount them hidden so they say their labels.
    if (!store.get().prepared && needsList()) {
      store.set({ prepared: true })
    }
    const shown = shownQuery
    shownQuery = null
    if (shown && store.get().query === shown.to) {
      return reportQuery(shown)
    }
    if (multiple || dirty || committing) {
      return
    }
    const first = listOf(value)[0]
    const label = first === undefined ? "" : selection.labelOf(first)
    if (store.get().query === label) {
      return
    }
    // A restore's late items show their label as quietly as the restore itself.
    if (selection.isFilling() && options().query === undefined) {
      store.set({ query: label, dirty: false })
    } else {
      setQuery(label, { reason: "imperative" })
    }
  })

  return api
}

const comboboxApi: (
  ...args: Parameters<typeof comboboxApiBody>
) => ComboboxApi = comboboxApiBody

// What an item part registers with: its props, and the group it's in.
type ComboboxItemMeta = {
  value: unknown
  label?: string
  keywords?: string[]
  disabled?: boolean
  group?: string
  index?: number
}

/**
 * `combobox`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface ComboboxApi extends ReturnType<typeof comboboxApiBody> {}

export {
  type ComboboxApi,
  comboboxApi,
  type ComboboxState,
  CREATE,
  initialComboboxState,
  syncComboboxState,
}
