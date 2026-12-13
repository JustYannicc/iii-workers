import { afterBind } from "../kernel/after-bind"
import { createChange } from "../kernel/input-source"
import type { PrimitiveContext } from "../kernel/primitive-types"
import type { Store } from "../kernel/store"
import { dispatchChange, formInternals } from "../forms/form"
import type { AsyncOptionsStatus } from "./async-options"
import {
  createFilteredListbox,
  itemKey,
  type ListData,
  type ListFilter,
  type ListHighlightDetails,
  type Listbox,
} from "./listbox"
import { isSelectAll, optionId } from "./listbox-keys"
import { noListing, type Listing } from "./listbox-listing"
import { isDisabled } from "./listbox-parts"
import { createLoadMore, matchMode } from "./listbox-search"
import { createValueSelection, type ValueSelection } from "./listbox-value"

type ListControlOptions = {
  open?: boolean
  defaultOpen?: boolean
  value?: unknown
  defaultValue?: unknown
  query?: string
  defaultQuery?: string
  multiple?: boolean
  disabled?: boolean
  readOnly?: boolean
  required?: boolean
  name?: string
  form?: string
  items?: ListData<any>
  emptyItems?: ListData<any>
  filter?: ListFilter<any>
  status?: AsyncOptionsStatus
  loop?: boolean
  itemToValue?: (item: any) => string
  itemToLabel?: (item: any) => string
  isItemEqualToValue?: (a: any, b: any) => boolean
  onHighlight?: (value: any, details: ListHighlightDetails) => void
  onLoadMore?: () => void
}

type ListControlState = {
  open: boolean
  mounted: boolean
  payload: unknown
  titled: boolean | null
  described: boolean | null
  modal: boolean | "pointer" | "trap-focus"
  value: unknown
  initial: unknown
  highlighted: string | null
  trigger: string | null
  prepared: boolean
  listed: boolean
  multiple: boolean
  disabled: boolean
  readOnly: boolean
  required: boolean
  name: string | undefined
  form: string | undefined
  formDisabled: boolean
  items: ListData<unknown> | undefined
  labels: number
  icons: number
  pageLocale: string | null
  query: string
  composingFrom: string | null
  focusInList: boolean
  status: AsyncOptionsStatus
  mounts: number
  settled: boolean
  presentation: "popover" | "sheet"
  groupLabels: readonly string[]
  listing: Listing
}

function initialListControlState(
  options: ListControlOptions,
  query = options.query ?? options.defaultQuery ?? ""
) {
  const empty = () => (options.multiple ? [] : null)
  const value =
    options.value !== undefined
      ? options.value
      : (options.defaultValue ?? empty())
  return {
    open: options.defaultOpen ?? false,
    mounted: options.open ?? options.defaultOpen ?? false,
    payload: undefined as unknown,
    titled: false,
    described: false,
    modal: false as boolean | "pointer" | "trap-focus",
    value,
    initial: options.defaultValue ?? empty(),
    highlighted: null as string | null,
    trigger: null as string | null,
    prepared: false,
    listed: false,
    multiple: !!options.multiple,
    disabled: !!options.disabled,
    readOnly: !!options.readOnly,
    required: !!options.required,
    name: options.name,
    form: options.form,
    formDisabled: false,
    items: options.items,
    labels: 0,
    icons: 0,
    pageLocale: null as string | null,
    query,
    composingFrom: null as string | null,
    focusInList: false,
    status: options.status ?? ("idle" as AsyncOptionsStatus),
    mounts: 0,
    settled: false,
    presentation: "popover" as "popover" | "sheet",
    groupLabels: [] as readonly string[],
    listing: noListing,
  }
}

function syncListControlState(options: ListControlOptions) {
  return {
    multiple: !!options.multiple,
    disabled: !!options.disabled,
    readOnly: !!options.readOnly,
    required: !!options.required,
    name: options.name,
    form: options.form,
    items: options.items,
    status: options.status ?? ("idle" as AsyncOptionsStatus),
    // Like a native control's default, changing it changes what a reset returns to.
    ...(options.defaultValue === undefined
      ? {}
      : { initial: options.defaultValue }),
    ...(options.open === undefined ? {} : { open: options.open }),
    ...(options.value === undefined ? {} : { value: options.value }),
    ...(options.query === undefined ? {} : { query: options.query }),
  }
}

function createListControl<
  Options extends ListControlOptions,
  State extends ListControlState,
  ValueReason extends string,
>(
  context: PrimitiveContext<Options, State, string>,
  config: {
    focus: "real" | "virtual" | (() => "real" | "virtual")
    filter: () => ListFilter<any> | undefined
    query: () => string
    showEmpty?: () => boolean
    contentElement: () => HTMLElement | undefined
    container?: () => HTMLElement | undefined
    blocked?: (
      entry: {
        key: string
        value: unknown
        pinned?: boolean
      },
      selection: ValueSelection
    ) => boolean
    skip?: (key: string) => boolean
  }
) {
  const { id, store, options, element } = context
  const change = createChange(context)
  const toKey = (value: unknown) => itemKey(value, options().itemToValue)

  const loadMore = createLoadMore({
    count: () => listbox.count(),
    query: config.query,
    status: () => store.get().status,
    onLoadMore: () => options().onLoadMore,
  })

  let mountsQueued = false
  const listbox = createFilteredListbox({
    store: store as unknown as Store<{
      highlighted: string | null
      labels: number
    }>,
    onDestroy: context.onDestroy,
    focus: config.focus,
    items: () => store.get().items,
    emptyItems: () => options().emptyItems,
    showEmpty: config.showEmpty,
    toKey,
    filter: config.filter,
    rank: () => typeof options().filter === "function",
    query: config.query,
    loop: () => options().loop ?? true,
    skipDisabled: true,
    active: () => store.get().open,
    blocked: config.blocked
      ? (entry) => config.blocked!(entry, selection)
      : undefined,
    onHighlight: (key, index, event) =>
      options().onHighlight?.(
        key === null || isSelectAll(key) || config.skip?.(key)
          ? null
          : (listbox.valueOf(key) ?? null),
        { index, event }
      ),
    onLastReached: loadMore.reached,
    container:
      config.container ?? (() => element("list") ?? config.contentElement()),
    scrollRoot: config.contentElement,
    // Parts that depend on the list, like the empty message and groups, update once per batch of items mounting.
    onRegister() {
      if (mountsQueued) {
        return
      }
      mountsQueued = true
      afterBind(() => {
        mountsQueued = false
        store.set({ mounts: store.get().mounts + 1 } as Partial<State>)
      })
    },
  })

  const selection = createValueSelection({
    store: store as unknown as Store<{
      value: unknown
      initial: unknown
      multiple: boolean
      items: ListData<unknown> | undefined
      labels: number
    }>,
    options,
    listbox,
    toKey,
    onDestroy: context.onDestroy,
  })

  // The element that takes part in the form: the custom element, or the hidden input.
  const formElement = () => {
    const root = element("root")
    if (formInternals(root)) {
      return root
    }
    return element("form-input")
  }

  function setValue(
    value: unknown,
    {
      reason = "imperative" as ValueReason,
      event,
    }: { reason?: ValueReason; event?: Event } = {}
  ) {
    const state = store.get()
    if (reason !== "reset" && (isDisabled(state) || state.readOnly)) {
      return false
    }
    selection.stopRestoring()
    const done = change("value", value as State["value"], {
      reason: reason as never,
      event,
    })
    if (done && reason !== "reset" && reason !== "restore") {
      dispatchChange(formElement())
    }
    return done
  }

  const hasValueIcon = () => context.props("value-icon") !== undefined
  // Whether the closed list must mount hidden for the value: for a label only
  // its item knows, or for a value icon, which copies its item's icon.
  // `items` and `itemToLabel` know every label, but not an icon.
  const needsList = () =>
    store.get().items || options().itemToLabel
      ? hasValueIcon() && selection.keys().length > 0
      : selection.needsItems(hasValueIcon())

  const internal = {
    options,
    listbox,
    selection,
    store,
    changeValue: setValue,
    hasValueIcon,
    needsList,
    loadMore,
    matchMode: () => matchMode(options().filter ?? "contains"),
    // Whether no item matches. Composed items register once the content binds.
    isEmpty: (state: State) =>
      (!!state.items || state.settled) && listbox.count() === 0,
    itemCount: () => listbox.count(),
    // The id aria-activedescendant points at, once that element is in the page.
    activeDescendant(state: State) {
      const { highlighted } = state
      if (!state.open || state.focusInList || highlighted === null) {
        return undefined
      }
      if (!listbox.element(highlighted)?.isConnected) {
        return undefined
      }
      return optionId(id, highlighted)
    },
    formElement,
    keyOf: toKey,
    isSelected: selection.isSelected,
    labels: selection.labels,
    queueLabels: selection.queueLabels,
    serialized: selection.keys,
    arrowElement: () => element("arrow"),
    // Web components read `default-value` as keys when items come later. Once
    // they arrive, a value that still names them takes their values, with no
    // change: it's still the default.
    adoptValue: (value: unknown) => store.set({ value } as Partial<State>),
    setFormDisabled(formDisabled: boolean) {
      store.set({ formDisabled } as Partial<State>)
    },
    // The browser restores a disabled or read-only control too, as a native one.
    restore(saved: string) {
      selection.restore(saved, (value) =>
        change("value", value as State["value"], {
          reason: "restore" as never,
        })
      )
    },
  }

  return {
    change,
    toKey,
    loadMore,
    listbox,
    selection,
    formElement,
    setValue,
    hasValueIcon,
    needsList,
    internal,
  }
}

function activateOption(
  listbox: Listbox,
  key: string,
  choose: (key: string, event?: Event) => void,
  event: Event
) {
  const el = listbox.element(key)
  // Links follow themselves, so routers and modifier keys work.
  if (el?.matches("a[href]")) {
    return el.click()
  }
  choose(key, event)
}

export {
  activateOption,
  createListControl,
  initialListControlState,
  syncListControlState,
}
