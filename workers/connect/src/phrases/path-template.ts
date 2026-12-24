// What path-template.ts says, by phrase id: connect's own words, rendered by said.ts. A template
// and its param names are a caller's, so no phrase repeats them.
import type { Phrases } from "../said-spec.ts";

export const pathTemplatePhrases = {
  "path-template.raw-twice": "The template holds more than one {+name}.",
  "path-template.raw-misplaced":
    "The template puts {+name} where a fixed prefix such as /api/v4/ should come first, one the URL reads as it is.",
  "path-template.stray-brace":
    "The template holds a { or } that is not a placeholder: write {name}, {name*} or {+name}, the name letters, digits and _.",
  "path-template.missing":
    "The template names {{count}} placeholder(s) without a param of that name.",
  "path-template.unused":
    "{{count}} param(s) have no placeholder in the template: put {name} where each goes, or leave it out.",
  "path-template.control-character":
    "A value for the template's path holds a control character such as a line break, as it is or percent-encoded (a % before 00 to 1F counts, as in 90%10). Some services read an id line by line, so no value in a path may hold one: use the item's id, or rename it there.",
  "path-template.raw-bad":
    "The <raw path> in the template holds a character no path may (a space, ?, #, a bare %), or a segment that is empty, . or ..",
  "path-template.segment-empty":
    "A {name*} in the template has a segment that is empty, . or .., which names nothing.",
  "path-template.value-empty":
    "A {name} in the template is empty, . or .., which names no segment.",
} as const satisfies Phrases<"path-template">;
