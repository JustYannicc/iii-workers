// What the rest of core may import from platform's files. import-layers checks every
// import from another folder against this list. Nothing imports this file, so bundles
// don't pay for it.
export { announce, prepareAnnouncements, setAnnouncer } from "./announce"
export {
  bindButtonElement,
  buttonElement,
  buttonElementAttrs,
  type ButtonElement,
  buttonRole,
  opensElsewhere,
} from "./button"
export { isAndroid, isBrowser, isIOS, isRTL } from "./env"
export { isField } from "./field"
export { measureViewportEarly, trackKeyboard } from "./keyboard"
export {
  activeLayers,
  bindPersistentLayer,
  escapeLayer,
  escapesLayerAbove,
  findLayer,
  inPersistentLayer,
  keepOnTop,
  lastClosed,
  lastEscape,
  type Layer,
  layerContains,
  layerCount,
  markClosed,
  openedSince,
  persistentLayers,
  pushLayer,
  raiseWhenBusy,
} from "./layers"
export { layoutBox, layoutOrigin, layoutSize } from "./layout"
export {
  activeElement,
  ariaKeyshortcuts,
  composedClosest,
  composedContains,
  formatShortcut,
  hasCommandModifier,
  initialApple,
  isApple,
  matchedShortcut,
  matchesShortcut,
  placeOf,
  prefersReducedMotion,
  rendersInside,
  supportsTopLayer,
  watchPortals,
} from "./platform"
export {
  type Anchor,
  type PortalProps,
  position,
  type PositionOptions,
  type PositionProps,
  preparePosition,
} from "./position"
export { pressedScrollbar } from "./scrollbar"
export { isLogical, physicalSide, type PhysicalSide, type Side } from "./sides"
export {
  afterPaint,
  ahead,
  enforceHidden,
  entering,
  registerUninherited,
  setStyle,
  visuallyHiddenStyle,
  writeStyle,
} from "./style"
