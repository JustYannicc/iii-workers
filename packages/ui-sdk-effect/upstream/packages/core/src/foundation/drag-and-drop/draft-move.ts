// What every move through a draft shares, in a list, a tree or between lists:
// the draft in state, which renders as the item moves, a drop that commits it
// through the primitive's change and says where it landed, and a cancel that
// puts it back. Focus follows a keyboard move, since the framework moving the
// focused element drops its focus.
import { keepFocus } from "../focus/keep-focus"
import { focusables } from "../focus/tabbable"
import { deriveState } from "../kernel/derive"
import { createSettle } from "../kernel/draft"
import { on } from "../kernel/events"
import type { Store } from "../kernel/store"

// What ended a move: a pointer letting go, or a key.
type DropReason = "drag" | "move-key"

// Where focus is in an item: on it (-1), or on which of the elements inside
// it that take focus, like its drag handle.
function focusIn(item: HTMLElement | undefined) {
  const active = item?.ownerDocument.activeElement
  return item && active && item.contains(active)
    ? [...item.querySelectorAll(focusables)].indexOf(active)
    : undefined
}

// Puts focus back at `at` in the item once the framework has rendered it,
// maybe as a new element.
function refocus(item: () => HTMLElement | undefined, at: number) {
  keepFocus(() => {
    const el = item()
    const target = el?.querySelectorAll<HTMLElement>(focusables)[at]
    return target && !target.matches(":disabled") ? target : el
  })
}

// A `move()` from a control in the item, like a Move up button, keeps focus
// there as a keyboard drop does. It's read first: the change can move the item.
function keepingFocus(
  item: () => HTMLElement | undefined,
  change: () => boolean
) {
  const at = focusIn(item())
  const done = change()
  if (done && at !== undefined) {
    refocus(item, at)
  }
  return done
}

function createDraftMove<
  State extends object,
  Draft extends { key: string; pointer: boolean },
  Value,
>({
  store,
  draft: draftKey,
  value: valueKey,
  shown,
  same,
  putDown,
  rebase,
  commit,
  say,
  element,
  step,
  onDestroy,
}: {
  store: Store<State>
  // The state keys of the draft and of the value it commits.
  draft: keyof State & string
  value: keyof State & string
  // The value as the draft shows it.
  shown: (draft: Draft) => Value
  // Whether two values are the same, so a drop that moved nothing commits nothing.
  same: (a: Value, b: Value) => boolean
  // The dropped draft as it waits for its value, with no item marked as moving.
  putDown: (draft: Draft) => Draft
  // The draft over a value the owner changed mid-move: picked up from it again,
  // put where the user moved it if they did, or null when the item is gone.
  rebase: (draft: Draft, value: Value, moved: boolean) => Draft | null
  // Commits a moved draft. Returns false when the change was canceled.
  commit: (
    draft: Draft,
    details: { reason: DropReason; event?: Event }
  ) => boolean
  // Tells screen readers the item dropped or went back, in the value it's shown in.
  say: (type: "drop" | "cancel", draft: Draft, shownValue: Value) => void
  element: (key: string) => HTMLElement | undefined
  step?: (commit: () => void) => void
  onDestroy: (cleanup: () => void) => void
}) {
  const stored = () => store.get()[draftKey] as Draft | null
  const value = () => store.get()[valueKey] as Value
  // A dropped draft isn't held, so keys and drags leave it alone.
  let held = false
  const draft = () => (held ? stored() : null)
  let moved = false
  // Read when the item is picked up, since a drag can render it as a new element before it ends.
  let grabbedAt: number | undefined
  let stopWatchingFocus: (() => void) | undefined
  const writeDraft = (next: Draft | null) => {
    const holding = !!next && next !== resting()
    if (holding && !draft()) {
      grabbedAt = focusIn(element(next.key))
    }
    // A move the app ended by removing the item leaves its watcher behind.
    if (!holding || !draft()) {
      stopWatchingFocus?.()
    }
    moved = holding && !!draft()
    held = holding
    store.set({ [draftKey]: next } as Partial<State>)
  }
  // Keeps the draft until a controlled value's new value arrives. That
  // renders in the owner's own update, so it skips `step`.
  const { settle, latest, resting, stop } = createSettle({
    store,
    value,
    draft: stored,
    setDraft: writeDraft,
    shown,
    same,
    putDown,
  })
  onDestroy(() => {
    stopWatchingFocus?.()
    stop()
  })
  // A write inside another, like the draft a drop clears, runs in its step.
  let stepping = false
  const inStep = (write: () => void) => {
    if (!step || stepping) {
      return write()
    }
    stepping = true
    try {
      step(write)
    } finally {
      stepping = false
    }
  }
  const setDraft = (next: Draft | null) => inStep(() => writeDraft(next))
  // A framework that renders the item as a new element gets focus in the same place.
  const focusLater = (key: string) =>
    refocus(() => element(key), focusIn(element(key)) ?? grabbedAt ?? -1)

  // Focus landing outside an item the keyboard picked up puts it back, as Tab does.
  function cancelWhenFocusLeaves(key: string) {
    const doc = element(key)?.ownerDocument
    if (!doc) {
      return
    }
    stopWatchingFocus?.()
    const off = on(
      doc,
      "focusin",
      (event) => {
        const item = element(key)
        if (!item || !event.composedPath().includes(item)) {
          stopWatchingFocus?.()
          cancel(false)
        }
      },
      { capture: true }
    )
    stopWatchingFocus = () => {
      off()
      stopWatchingFocus = undefined
    }
  }

  deriveState({ store }, [draftKey], (state) => {
    const current = state[draftKey] as Draft | null
    if (!current || !held) {
      return
    }
    const next = rebase(current, latest(state[valueKey] as Value), moved)
    if (next && same(shown(next), shown(current))) {
      return
    }
    return { [draftKey]: next } as Partial<State>
  })

  function drop(reason: DropReason, event?: Event) {
    const current = draft()
    if (!current) {
      return
    }
    held = false
    stopWatchingFocus?.()
    const before = value()
    const changed = !same(shown(current), latest())
    inStep(() => {
      if (changed && !commit(current, { reason, event })) {
        writeDraft(resting())
        say("cancel", current, latest())
        return
      }
      say("drop", current, shown(current))
      if (!changed) {
        writeDraft(resting())
      } else if (value() !== before) {
        writeDraft(null)
      } else {
        settle(current, before)
      }
    })
    if (!current.pointer) {
      focusLater(current.key)
    }
  }

  function cancel(refocus = true) {
    const current = draft()
    if (!current) {
      return
    }
    setDraft(resting())
    say("cancel", current, latest())
    if (!current.pointer && refocus) {
      focusLater(current.key)
    }
  }

  return {
    draft,
    latest,
    setDraft,
    inStep,
    focusLater,
    cancelWhenFocusLeaves,
    drop,
    cancel,
  }
}

export { createDraftMove, keepingFocus }
