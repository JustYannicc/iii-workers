// A microtask, so a write made as a part binds lands once any hydration around
// it is done, not under the server's attributes. React runs them at the end of
// its commit (`runBindWrites`), so `act()` mounts leave no update behind.
const pending = new Set<() => void>()
let scheduled = false

function afterBind(write: () => void) {
  pending.add(write)
  if (!scheduled) {
    scheduled = true
    queueMicrotask(runBindWrites)
  }
}

function runBindWrites() {
  scheduled = false
  try {
    for (const write of pending) {
      pending.delete(write)
      write()
    }
  } finally {
    if (pending.size && !scheduled) {
      scheduled = true
      queueMicrotask(runBindWrites)
    }
  }
}

export { afterBind, runBindWrites }
