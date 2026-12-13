import { itemIconPart } from "../../foundation/lists/item-icon"
import { layoutBox } from "../../foundation/platform/layout"
import { bindIndicator } from "../../foundation/selection/indicator"
import type { SlotFactory } from "../../foundation/kernel/primitive-types"
import type {
  TabsApi,
  TabsDirection,
  TabsIndicatorProps,
  TabsIndicatorState,
} from "./tabs"

type IndicatorStore = {
  value: string | null
  direction: TabsDirection
}

const indicatorVariables = [
  "left",
  "right",
  "top",
  "bottom",
  "width",
  "height",
] as const

function writeIndicator(
  el: HTMLElement,
  rect: ReturnType<typeof layoutBox> | undefined
) {
  for (const name of indicatorVariables) {
    if (rect) {
      el.style.setProperty(`--active-tab-${name}`, `${rect[name]}px`)
    } else {
      el.style.removeProperty(`--active-tab-${name}`)
    }
  }
  el.toggleAttribute("data-visible", rect !== undefined)
}

const tabsSlot: SlotFactory<IndicatorStore, TabsApi> = (definition) =>
  definition

const tabsItemIcons = /* @__PURE__ */ (() => ({
  slots: {
    "tab-icon": tabsSlot(
      itemIconPart<IndicatorStore, TabsApi>({
        component: "tabs",
        item: '[role="tab"]',
        list: '[role="tablist"]',
      })
    ),
  },
}))()

const tabsIndicator = /* @__PURE__ */ (() => ({
  slots: {
    indicator: tabsSlot<TabsIndicatorProps, TabsIndicatorState>({
      role: "presentation",
      props: { followHover: "boolean" },
      state: (state, { api }) => ({
        orientation: api.internal.orientation(),
        direction: state.direction,
      }),
      attrs: (state, { api }) => ({
        "data-orientation": api.internal.orientation(),
        "data-activation-direction": state.direction,
      }),
      bind(el, part) {
        const { api, store } = part
        let value = store.get().value
        return bindIndicator({
          followHover: () => !!part.props.followHover,
          list: () => api.internal.listElement() ?? el.parentElement,
          active: () => {
            const { value } = store.get()
            return value === null ? undefined : api.internal.tabElement(value)
          },
          itemSelector: '[role="tab"]',
          subscribe(remeasure) {
            const unsubscribe = store.subscribe(() => {
              if (store.get().value === value) {
                return
              }
              value = store.get().value
              // Ahead of the render, so styles that skip transitions while
              // the direction is "none" animate the first move too.
              el.setAttribute(
                "data-activation-direction",
                store.get().direction
              )
              remeasure()
            })
            const offTabsChange = api.internal.onTabsChange(remeasure)
            return () => {
              unsubscribe()
              offTabsChange()
            }
          },
          write: (box) => writeIndicator(el, box),
        })
      },
    }),
  },
}))()

export { tabsIndicator, tabsItemIcons }
