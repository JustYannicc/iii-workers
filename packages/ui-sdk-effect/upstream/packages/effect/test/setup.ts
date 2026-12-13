// happy-dom has no Web Animations API on every element. Core asks elements
// for their animations when a popup closes, so an element answers with none.
Element.prototype.getAnimations ??= () => []

// A browser marks a canceled animation's rejected `finished` as handled;
// happy-dom leaves it unhandled, which fails the run when a sheet closes.
if (typeof Animation !== "undefined") {
  const cancel = Animation.prototype.cancel
  Animation.prototype.cancel = function (this: Animation) {
    this.finished.catch(() => {})
    cancel.call(this)
  }
}
