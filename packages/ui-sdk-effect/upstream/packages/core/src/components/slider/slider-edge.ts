// Right to left, an edge-aligned thumb moves back the other way. layer.css
// carries the same rule for markup before it hydrates.
const edgeRule =
  '@layer ui-sdk{:where([data-slot="slider-thumb"]:dir(rtl)){--slider-thumb-sign:1}}'

export { edgeRule }
