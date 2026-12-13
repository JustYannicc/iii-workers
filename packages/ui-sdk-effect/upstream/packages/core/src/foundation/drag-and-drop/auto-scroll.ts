// Scrolling while dragging near an edge, so a drag can reach what's out of
// view: a card to a column off screen, a row past the bottom of a long list.
// The closer the pointer is to the edge, the faster it scrolls.

/**
 * How `createAutoScroll` scrolls.
 * @experimental
 */
type AutoScrollOptions = {
  /** How far in from an edge scrolling starts, in pixels. @defaultValue 48 */
  edge?: number
  /** The fastest it scrolls, in pixels per frame, with the pointer at the edge. @defaultValue 18 */
  speed?: number
  /**
   * Runs after each frame that scrolled, so a drag can find its target again under a pointer that
   * didn't move. `scrolled` says how far each scroller it moved has gone since the drag began, in
   * pixels, with the page as `document.scrollingElement`.
   */
  onScroll?: (details: {
    scrolled: { scroller: Element; x: number; y: number }[]
  }) => void
  /** The element being dragged, which sits under the pointer, so the scrollers under it are found instead of its own. */
  ignore?: () => Element | null | undefined
  /**
   * How much of a scroller other content covers from each side, like a sticky header, in pixels.
   * Its edge starts past it. The page is `document.scrollingElement`.
   */
  inset?: (
    scroller: Element
  ) =>
    | number
    | { top?: number; right?: number; bottom?: number; left?: number }
    | undefined
}

const scrollable = (el: Element, axis: "x" | "y") => {
  const style = getComputedStyle(el)
  const overflow = axis === "x" ? style.overflowX : style.overflowY
  return (
    /auto|scroll|overlay/.test(overflow) &&
    (axis === "x"
      ? el.scrollWidth > el.clientWidth
      : el.scrollHeight > el.clientHeight)
  )
}

const sidesOf = (inset: ReturnType<NonNullable<AutoScrollOptions["inset"]>>) =>
  typeof inset === "number"
    ? { top: inset, right: inset, bottom: inset, left: inset }
    : {
        top: inset?.top ?? 0,
        right: inset?.right ?? 0,
        bottom: inset?.bottom ?? 0,
        left: inset?.left ?? 0,
      }

// How fast to go along one axis: negative toward the start, by how deep into the edge band the pointer is.
function velocity(
  at: number,
  start: number,
  end: number,
  edge: number,
  speed: number
) {
  const band = Math.min(edge, (end - start) / 3)
  if (at < start + band) {
    return -speed * Math.min(1, (start + band - at) / band)
  }
  if (at > end - band) {
    return speed * Math.min(1, (at - (end - band)) / band)
  }
  return 0
}

/**
 * Scrolls the scrollers under a dragging pointer when it nears their edges,
 * the innermost first, then the window. Call `update` from every pointer move
 * and `stop` when the drag ends:
 *
 * ```ts
 * const scroll = createAutoScroll({ onScroll: () => findDropTarget(lastX, lastY) })
 * // onMove: scroll.update(x, y)
 * // onEnd: scroll.stop()
 * ```
 * @experimental
 */
function createAutoScroll(options: AutoScrollOptions = {}) {
  let point: { x: number; y: number } | null = null
  let frame = 0
  let starts = new Map<Element, { x: number; y: number }>()
  // A drag held past the edge of the scroller it was last over keeps scrolling that one.
  let last: Element | null = null

  const isPage = (el: Element) =>
    el === (document.scrollingElement ?? document.documentElement)
  const positionOf = (el: Element) =>
    isPage(el)
      ? { x: window.scrollX, y: window.scrollY }
      : { x: el.scrollLeft, y: el.scrollTop }

  const scrollBy = (el: Element, axis: "x" | "y", by: number) => {
    const before = positionOf(el)
    if (!starts.has(el)) {
      starts.set(el, before)
    }
    if (isPage(el)) {
      window.scrollBy(axis === "x" ? by : 0, axis === "y" ? by : 0)
    } else if (axis === "x") {
      el.scrollLeft += by
    } else {
      el.scrollTop += by
    }
    return positionOf(el)[axis] !== before[axis]
  }

  function tick() {
    frame = 0
    if (!point || typeof document === "undefined") {
      return
    }
    const edge = options.edge ?? 48
    const speed = options.speed ?? 18
    let moved = false
    const ignored = options.ignore?.()
    const hit =
      document
        .elementsFromPoint(point.x, point.y)
        .find((hit) => !ignored?.contains(hit)) ?? null
    let el: Element | null = hit
    // Over the space around it, or out of the window, not over another list or target.
    if (last?.isConnected && (!hit || (hit !== last && hit.contains(last)))) {
      el = last
    } else {
      let under = hit
      while (under && !(scrollable(under, "x") || scrollable(under, "y"))) {
        under = under.parentElement
      }
      last = under
    }
    const done = { x: false, y: false }
    while (el && !(done.x && done.y)) {
      const rect = el.getBoundingClientRect()
      let inset: ReturnType<typeof sidesOf> | undefined
      for (const axis of ["x", "y"] as const) {
        // Past a top or bottom edge scrolls only in line with the scroller, not off to its side.
        const across =
          axis === "x"
            ? point.y >= rect.top && point.y <= rect.bottom
            : point.x >= rect.left && point.x <= rect.right
        if (done[axis] || !across || !scrollable(el, axis)) {
          continue
        }
        inset ??= sidesOf(options.inset?.(el))
        const v =
          axis === "x"
            ? velocity(
                point.x,
                rect.left + inset.left,
                rect.right - inset.right,
                edge,
                speed
              )
            : velocity(
                point.y,
                rect.top + inset.top,
                rect.bottom - inset.bottom,
                edge,
                speed
              )
        if (v && scrollBy(el, axis, v)) {
          done[axis] = moved = true
        }
      }
      el = el.parentElement
    }
    const page = document.scrollingElement ?? document.documentElement
    if (!done.y) {
      const inset = sidesOf(options.inset?.(page))
      const v = velocity(
        point.y,
        inset.top,
        window.innerHeight - inset.bottom,
        edge,
        speed
      )
      if (v && scrollBy(page, "y", v)) {
        moved = true
      }
    }
    if (moved) {
      options.onScroll?.({
        scrolled: [...starts].map(([scroller, start]) => {
          const at = positionOf(scroller)
          return { scroller, x: at.x - start.x, y: at.y - start.y }
        }),
      })
      frame = requestAnimationFrame(tick)
    }
  }

  return {
    /** The pointer moved to `x`, `y` in viewport pixels. Starts scrolling if it's near an edge. */
    update(x: number, y: number) {
      point = { x, y }
      if (!frame) {
        frame = requestAnimationFrame(tick)
      }
    },
    /** Stops scrolling, like when the drag ends. */
    stop() {
      point = null
      last = null
      starts = new Map()
      if (frame) {
        cancelAnimationFrame(frame)
      }
      frame = 0
    },
  }
}

export { type AutoScrollOptions, createAutoScroll }
