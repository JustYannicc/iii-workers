// Enter and exit animations without a framework: data-starting-style for the
// first frame, data-ending-style while animating out, from animateOut and from
// a part's attrs (exitAttrs). Unmounting waits for them, with a timeout.
import { dev, measured } from "#dev"
import { entering } from "../platform/style"

const pendingResets = new WeakMap<HTMLElement, () => void>()
const starting = new Map<HTMLElement, number>()
let changes: MutationRecord[] = []
let watcher: MutationObserver | undefined

/**
 * Starts an element's enter animation: `data-starting-style` for its first
 * frame, so CSS transitions from it. `done` runs once the animation has
 * finished, for parts that hold a measured size while animating. Returns a
 * cleanup that stops it.
 * @stable
 */
function animateIn(el: HTMLElement, done?: () => void) {
  pendingResets.get(el)?.()
  // An element already shown would transition to its starting style and back,
  // so it jumps there with what's inside it, like an icon's path. Anything
  // already moving eases back instead. jsdom has no getAnimations.
  if (entering.delete(el)) {
    el.setAttribute("data-starting-style", "")
    queueStart(el)
  } else {
    const running = el.getAnimations?.({ subtree: true }).filter(isTransition)
    el.setAttribute("data-starting-style", "")
    if (running?.every((animation) => targetOf(animation) !== el)) {
      finishAll(
        el
          .getAnimations({ subtree: true })
          .filter(
            (animation): animation is CSSTransition =>
              isTransition(animation) &&
              !running.some((moving) => continues(animation, moving))
          )
      )
    }
  }
  let stopWaiting: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const frame = requestAnimationFrame(
    () =>
      (timer = setTimeout(() => {
        el.removeAttribute("data-starting-style")
        if (done) {
          stopWaiting = whenFinished(el, done)
        }
      }))
  )
  return () => {
    starting.delete(el)
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    stopWaiting?.()
    el.removeAttribute("data-starting-style")
  }
}

// Elements that mount together, like the checked items of a menu that opens,
// flush style once, after the calls of this task and before any frame. A change
// inside one after its call, like an item highlighted as it opens, still plays.
function queueStart(el: HTMLElement) {
  const Observer = el.ownerDocument?.defaultView?.MutationObserver
  if (!Observer) {
    return finishAll(startedIn(el, 0, new Map()))
  }
  if (!starting.size) {
    queueMicrotask(jumpToStart)
  }
  watcher ??= new Observer((records) => changes.push(...records))
  record()
  watcher.observe(el, { attributes: true, childList: true, subtree: true })
  starting.set(el, changes.length)
}

function record() {
  changes.push(...(watcher?.takeRecords() ?? []))
}

// Each node changed in this task, with when it last changed.
function changedAtNow() {
  record()
  const changedAt = new Map<Node, number>()
  changes.forEach((change, index) => {
    const nodes =
      change.type === "attributes" ? [change.target] : change.addedNodes
    nodes.forEach((node) => changedAt.set(node, index))
  })
  return changedAt
}

function jumpToStart() {
  const changedAt = changedAtNow()
  watcher?.disconnect()
  // A new one each batch, so it never keeps a window that's gone, like a removed iframe's.
  watcher = undefined
  const started = [...starting].map(([el, since]) =>
    startedIn(el, since, changedAt)
  )
  starting.clear()
  changes = []
  started.forEach(finishAll)
}

// The transitions an element's starting style began: all but those on a node
// that changed after its call, or inside one.
function startedIn(
  el: HTMLElement,
  since: number,
  changedAt: Map<Node, number>
) {
  return (el.getAnimations?.({ subtree: true }) ?? []).filter(
    (animation): animation is CSSTransition => {
      let node: Node | null | undefined = targetOf(animation)
      for (; node && node !== el; node = node.parentNode) {
        if ((changedAt.get(node) ?? -1) >= since) {
          return false
        }
      }
      return isTransition(animation)
    }
  )
}

function finishAll(animations: CSSTransition[]) {
  for (const animation of animations) {
    // A transition with an infinite end or no playback rate can't finish.
    try {
      animation.finish()
    } catch {}
  }
}

// `animateIn` for an element that wasn't showing before, like one that binds as it mounts.
function animateEntering(el: HTMLElement, done?: () => void) {
  entering.add(el)
  return animateIn(el, done)
}

const isTransition = (animation: Animation): animation is CSSTransition =>
  "transitionProperty" in animation

const targetOf = (animation: Animation) =>
  (animation.effect as KeyframeEffect | null)?.target

const continues = (animation: CSSTransition, moving: CSSTransition) =>
  targetOf(animation) === targetOf(moving) &&
  animation.transitionProperty === moving.transitionProperty

function seconds(value: string) {
  return value.split(",").map((part) => {
    // An element outside the page reports no duration at all.
    const number = parseFloat(part) || 0
    return part.trim().endsWith("ms") ? number / 1000 : number
  })
}

// The longest transition or one iteration of the longest animation, in ms,
// on the element or its ::backdrop, which a popup in the top layer animates too.
function longest(el: HTMLElement) {
  return Math.max(
    durationOf(getComputedStyle(el)),
    durationOf(getComputedStyle(el, "::backdrop"))
  )
}

function durationOf(style: CSSStyleDeclaration) {
  const pairs = (durations: string, delays: string, iterations = "1") => {
    const d = seconds(durations)
    const l = seconds(delays)
    const n = iterations
      .split(",")
      .map((part) => (part.trim() === "infinite" ? 1 : parseFloat(part) || 1))
    return d.map(
      (duration, index) =>
        (duration * (n[index % n.length] ?? 1) + (l[index % l.length] ?? 0)) *
        1000
    )
  }
  return Math.max(
    0,
    ...pairs(style.transitionDuration, style.transitionDelay),
    ...pairs(
      style.animationDuration,
      style.animationDelay,
      style.animationIterationCount
    )
  )
}

// How long, in ms, until the last of these animations ends. Script animations,
// like a sheet's spring, have no CSS duration to read, so their own timing
// counts. Infinite ones are left to the CSS fallback.
function remaining(animations: Animation[]) {
  let longestLeft = 0
  for (const animation of animations) {
    const timing = animation.effect?.getComputedTiming()
    const end = Number(timing?.endTime)
    if (!timing || !Number.isFinite(end)) {
      continue
    }
    const left = end - (Number(timing.localTime) || 0)
    longestLeft = Math.max(longestLeft, left + (isHeld(animation) ? held : 0))
  }
  return longestLeft
}

// An animation held paused at its start until a first frame, like a sheet's
// open, hasn't started yet: it may start as late as a slow first frame.
const held = 1000

const isHeld = (animation: Animation) =>
  animation.playState === "paused" &&
  animation.startTime === null &&
  !Number(animation.currentTime)

// A scroll-driven animation runs on its scroller's timeline, so it has no end in time.
const onClock = (animation: Animation) =>
  !animation.timeline || !("source" in animation.timeline)

// A bar paused under the pointer has no start time either, nor has one the
// exit lets run again, but it has run already. Neither is the exit's.
const pausedBefore = (animation: Animation) =>
  animation.playState === "paused" ||
  (animation.pending && Number(animation.currentTime) > 0)

// Only what an exit starts holds it. One it starts in script, like a sheet's
// settle, starts no earlier than this frame; a progress bar inside started
// before, or is paused. An enter reads a frame late, so keeps them all.
const startsNow = (animation: Animation) =>
  onClock(animation) &&
  !pausedBefore(animation) &&
  (animation.pending ||
    typeof animation.startTime !== "number" ||
    animation.startTime >= Number(animation.timeline?.currentTime ?? Infinity))

function whenFinished(
  el: HTMLElement,
  done: () => void,
  holds: (animation: Animation) => boolean = onClock
) {
  let finished = false
  // Reading animations flushes styles, so transitions just triggered are
  // included. jsdom has no getAnimations.
  const animations = el.getAnimations?.({ subtree: true }).filter(holds) ?? []
  const finish = () => {
    if (finished) {
      return
    }
    finished = true
    clearTimeout(timer)
    done()
  }
  const timer = animations.length
    ? setTimeout(finish, Math.max(longest(el), remaining(animations)) + 50)
    : undefined
  if (!animations.length) {
    if (dev) {
      measured(finish)
    } else {
      finish()
    }
  } else {
    Promise.allSettled(animations.map((animation) => animation.finished)).then(
      finish
    )
  }
  return () => {
    finished = true
    clearTimeout(timer)
  }
}

/**
 * Writes `data-open` or `data-closed` now, ahead of the framework's render,
 * which writes the same one. Exit keyframes keyed on `[data-closed]` are then
 * running when `animateOut` reads them.
 */
function writeOpen(el: HTMLElement, open: boolean) {
  el.toggleAttribute("data-open", open)
  el.toggleAttribute("data-closed", !open)
}

/**
 * Plays an element's exit animation: `data-ending-style` and `inert` while
 * it animates out, then `done`, once every running animation has finished or
 * a timeout from the computed durations has passed. Unmount the element in
 * `done`: after an animation it keeps `data-ending-style` until then, and
 * loses it and `inert` two frames later if it stays mounted. Keep the part
 * rendered with its closed state until `done`, so a framework render before
 * then doesn't bring back its open look. Returns a cleanup that stops it.
 * @stable
 */
function animateOut(el: HTMLElement, done: () => void) {
  return exit(el, (settle, animated) => {
    settle(animated)
    done()
  })
}

// Parts that leave together, like a popup's content and its backdrop, keep
// their ending styles until the last one finishes, so a shorter exit doesn't
// run back to the open look while the others still play.
function animateOutTogether(els: HTMLElement[], done: () => void) {
  let left = els.length
  let animated = false
  const settles: ((animated: boolean) => void)[] = []
  const stops = els.map((el) =>
    exit(el, (settle, moved) => {
      settles.push(settle)
      animated ||= moved
      if (--left > 0) {
        return
      }
      settles.forEach((settle) => settle(animated))
      done()
    })
  )
  return () => stops.forEach((stop) => stop())
}

// A part rendered while it animates out carries the ending style, so a
// framework that renders a controlled change before the instance hears it,
// like React, commits it with the state that starts the exit.
const exitAttrs = (exiting: boolean) => ({
  "data-ending-style": exiting ? "" : undefined,
})

function exit(
  el: HTMLElement,
  finished: (settle: (animated: boolean) => void, animated: boolean) => void
) {
  pendingResets.get(el)?.()
  const since = starting.get(el)
  if (since !== undefined) {
    starting.delete(el)
    finishAll(startedIn(el, since, changedAtNow()))
  }
  el.removeAttribute("data-starting-style")
  el.setAttribute("data-ending-style", "")
  const wasInert = el.hasAttribute("inert")
  if (!wasInert) {
    el.setAttribute("inert", "")
  }
  // An owner that writes `inert` during the exit, like `inert={!open}` on a panel
  // kept mounted, keeps what it wrote.
  const Observer = el.ownerDocument?.defaultView?.MutationObserver
  let written = false
  const owner = Observer && new Observer(() => (written = true))
  owner?.observe(el, { attributeFilter: ["inert"] })
  let frame = 0
  const reset = () => {
    cancelAnimationFrame(frame)
    pendingResets.delete(el)
    el.removeAttribute("data-ending-style")
    written ||= !!owner?.takeRecords().length
    owner?.disconnect()
    if (!written) {
      el.toggleAttribute("inert", wasInert)
    }
  }
  // Frameworks unmount on their next render, and CSS keyed on the ending style
  // would show the open look until then. A frame requested as animations
  // finish can still run before this frame's paint, hence two.
  const settle = (animated: boolean) => {
    if (!animated) {
      return reset()
    }
    pendingResets.set(el, reset)
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(reset)
    })
  }
  let isAnimating = false
  const stop = whenFinished(el, () => finished(settle, isAnimating), startsNow)
  // Without animations `finished` ran already, before anything painted the ending style.
  isAnimating = true
  return () => {
    stop()
    reset()
  }
}

export {
  animateEntering,
  animateIn,
  animateOut,
  animateOutTogether,
  exitAttrs,
  writeOpen,
}
