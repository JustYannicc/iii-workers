// Safari sends `scrollend` while a trackpad's momentum still runs, so a
// scroller holds a rest that comes while the wheel still turns, and rests on
// its own timer once the wheel and the scroll are quiet.

function createWheelRest(wait: number) {
  let wheelAt = -Infinity
  let held = false
  return {
    /** Hears a wheel event, and says whether it scrolls along the scroller's axis. */
    wheel(event: WheelEvent, vertical: boolean) {
      // Off macOS, Chromium sends a Shift+wheel's sideways scroll as `deltaY`.
      const shifted = event.shiftKey && !event.deltaX
      const sideways = shifted ? event.deltaY : event.deltaX
      const down = shifted ? 0 : event.deltaY
      if (!(vertical ? down : sideways)) {
        return false
      }
      wheelAt = performance.now()
      return true
    },
    /** Whether a rest now comes while the wheel still turns, and so waits. */
    holds() {
      held = performance.now() - wheelAt < wait
      return held
    },
    /** Whether the last rest waited, so the scroll rests on a timer, not at `scrollend`. */
    held: () => held,
  }
}

export { createWheelRest }
