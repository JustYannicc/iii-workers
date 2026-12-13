// A toast region's parts and the attributes they carry.
import { ariaKeyshortcuts } from "../../foundation/platform/platform"
import { idPart } from "../../foundation/kernel/attrs"
import type { SlotFactory } from "../../foundation/kernel/primitive-types"
import type {
  ToastActionProps,
  ToastButtonState,
  ToastCloseProps,
  ToastProgressState,
  ToastRegionState,
  ToastState,
} from "./toast"
import {
  findItem,
  hasToasts,
  isExpanded,
  isPaused,
  type ToastRegionApi,
  type ToastRegionStoreState,
} from "./toast-api"

// Renderers fill `toast` from the toast around the part, so it's set by now.
type ToastPart = { toast?: string }

const toastSlots = (
  slot: SlotFactory<ToastRegionStoreState, ToastRegionApi>
) => ({
  region: slot<{}, ToastRegionState>({
    // A landmark only while there's something in it.
    role: (state) => (hasToasts(state.items) ? "region" : undefined),
    roles: ["region"],
    attrs: (state) => {
      const open = hasToasts(state.items)
      return {
        "aria-label": open ? (state.label ?? "Notifications") : undefined,
        "aria-keyshortcuts":
          open && state.shortcut ? ariaKeyshortcuts(state.shortcut) : undefined,
        "data-side": state.side,
        "data-align": state.align,
        "data-expanded": isExpanded(state) ? "" : undefined,
      }
    },
    state: (state) => ({
      side: state.side,
      align: state.align,
      expanded: isExpanded(state),
      toasts: state.items,
    }),
    on: {
      keydown: (event, { el, api }) =>
        el && api.internal.regionKeydown(event, el),
    },
    bind: (el, { api }) => api.internal.bindRegion(el),
  }),
  list: slot({}),
  root: slot<{}, ToastState>({
    present: (state, { key }) => !!findItem(state.items, key),
    attrs: (state, { key }) => {
      const item = findItem(state.items, key)
      if (!item) {
        return {}
      }
      return {
        tabindex: "0",
        "data-type": item.toast.type,
        // A closing toast keeps it, so it leaves from where it was.
        "data-front": item.index === 0 ? "" : undefined,
        "data-expanded": isExpanded(state) ? "" : undefined,
        "data-paused": isPaused(state, item) ? "" : undefined,
        // Swipes are the toast's, not the page's. Always a style, since a
        // renderer drops the attribute, and the variables on it, with the last one.
        style:
          item.toast.dismissible === false
            ? "touch-action:auto"
            : "touch-action:none",
      }
    },
    state: (state, { key }) => {
      const item = findItem(state.items, key)
      return {
        type: item?.toast.type ?? "default",
        index: item?.index ?? 0,
        front: !!item && item.index === 0,
        expanded: isExpanded(state),
        paused: !!item && isPaused(state, item),
        // A part can render once more after its toast left the region.
        leaving: !item || item.leaving,
      }
    },
    on: {
      keydown: (event, { key, api }) => {
        if (event.key !== "Escape") {
          return
        }
        const toast = api.internal
          .toaster()
          .toasts()
          .find((item) => item.id === key)
        if (!toast || toast.dismissible === false) {
          return
        }
        // Handled here, so a modal dialog beneath stays open.
        event.preventDefault()
        api.internal.close(key, "escape-key", event)
      },
    },
    bind: (el, { key, api }) => api.internal.bindToast(el, key),
  }),
  title: slot({
    props: { id: { kind: "string", from: "root" } },
    attrs: (_, { id, key }) => ({ id: `${id}-${idPart(key)}-title` }),
    bind: (_, { key, api }) => {
      api.internal.label(key)
      return () => queueMicrotask(() => api.internal.label(key))
    },
  }),
  description: slot({
    props: { id: { kind: "string", from: "root" } },
    attrs: (_, { id, key }) => ({ id: `${id}-${idPart(key)}-description` }),
    bind: (_, { key, api }) => {
      api.internal.label(key)
      return () => queueMicrotask(() => api.internal.label(key))
    },
  }),
  action: slot<ToastPart & ToastActionProps, ToastButtonState>({
    props: {
      id: "id",
      toast: { kind: "string", from: "root.id" },
      onAction: "action",
      dismiss: "boolean",
    },
    attrs: (state, { key }) => buttonAttrs(state.buttons[key]),
    state: (state, { key }) => ({
      pending: !!state.buttons[key]?.pending,
      error: state.buttons[key]?.error,
    }),
    press: ({ key, props, api }, event) => {
      const action = api.internal
        .toaster()
        .toasts()
        .find((toast) => toast.id === props.toast)?.action
      api.internal.press(
        key,
        props.toast!,
        props.onAction ?? action?.onAction,
        props.dismiss ?? action?.dismiss ?? true,
        "action",
        event
      )
    },
  }),
  close: slot<ToastPart & ToastCloseProps, ToastButtonState>({
    props: {
      id: "id",
      toast: { kind: "string", from: "root.id" },
      action: "action",
    },
    attrs: (state, { key }) => buttonAttrs(state.buttons[key]),
    state: (state, { key }) => ({
      pending: !!state.buttons[key]?.pending,
      error: state.buttons[key]?.error,
    }),
    press: ({ key, props, api }, event) =>
      api.internal.press(
        key,
        props.toast!,
        props.action,
        true,
        "close-press",
        event
      ),
  }),
})

// Parts a region ships only once a page renders them. Each part registers its
// feature with `use` before it reads a slot.
const toastSlot: SlotFactory<ToastRegionStoreState, ToastRegionApi> = (
  definition
) => definition

/**
 * The `progress` slot: a bar that runs out with its toast's timer.
 * A feature, so a region that never renders one ships none of its code.
 */
const toastProgress = /* @__PURE__ */ (() => ({
  slots: {
    progress: toastSlot<{}, ToastProgressState>({
      props: { id: { kind: "string", from: "root" } },
      // A toast that stays until it's dismissed has no time to run out.
      present: (state, { key }) =>
        Number.isFinite(findItem(state.items, key)?.toast.duration),
      attrs: (state, { key }) => ({
        "aria-hidden": "true",
        "data-paused": holdsProgress(state, key) ? "" : undefined,
      }),
      state: (state, { key }) => ({ paused: holdsProgress(state, key) }),
      bind: (el, { key, api }) => placeProgress(api, key, el),
    }),
  },
  extend(api: ToastRegionApi) {
    api.internal.hooks.restarted = (toastId) => placeProgress(api, toastId)
  },
}))()

// A closing toast's timer is over, so its bar stops where it is.
function holdsProgress(state: ToastRegionStoreState, toastId: string) {
  const item = findItem(state.items, toastId)
  return !!item && (item.leaving || isPaused(state, item))
}

// Puts a progress bar where its toast's timer is: its CSS animation runs for
// the whole duration, from the time already gone. So a timer that starts over
// takes the bar back, and a bar that mounts late picks up midway.
function placeProgress(
  api: ToastRegionApi,
  toastId: string,
  bar = api.internal.element("progress", toastId)
) {
  const { timers } = api.internal
  const duration = timers.duration(toastId) ?? Infinity
  if (!bar || !Number.isFinite(duration)) {
    return
  }
  const gone = duration - (timers.remaining(toastId) ?? duration)
  // On the bar too, since it may bind before its toast does, as in React.
  bar.style.setProperty("--toast-duration", `${duration}ms`)
  for (const animation of bar.getAnimations?.({ subtree: true }) ?? []) {
    if ("animationName" in animation) {
      animation.currentTime = gone
    }
  }
}

function buttonAttrs(state: ToastButtonState | undefined) {
  return {
    "data-pending": state?.pending ? "" : undefined,
    "aria-busy": state?.pending ? "true" : undefined,
    // Presses do nothing while it's pending. Not the native attribute, which would drop focus.
    "aria-disabled": state?.pending ? "true" : undefined,
  }
}

export { toastProgress, toastSlots }
