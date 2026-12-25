// Confluence's storage format as a tree, read strictly: what does not parse as the XML Confluence
// documents is an answer of its own, never a guess. What the elements mean is in storage-says.ts.
// https://confluence.atlassian.com/doc/confluence-storage-format-790796544.html

/** An element or a piece of text, its entities decoded; or what stood in CDATA or in a comment. */
export type StorageNode =
  | { readonly text: string; readonly as: "comment" | "raw" | "text" }
  | {
      readonly tag: string;
      readonly attributes: ReadonlyMap<string, string>;
      readonly children: readonly StorageNode[];
    };
export type StorageElement = Extract<StorageNode, { readonly tag: string }>;

export const isElement = (node: StorageNode): node is StorageElement =>
  "tag" in node;

/** Why a text is no storage format, or cannot be said; the words of the text in it are the caller's. */
export interface Problem {
  readonly problem: string;
}

/** HTML's names for the characters from U+00A0 to U+00FF, in their order. */
const LATIN =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(
    " "
  );
const FIRST_LATIN = 0xa0;
/** Every other name of HTML's: XML's own five, punctuation, arrows, signs and Greek. */
const OTHERS =
  "amp & lt < gt > quot \" apos ' OElig Œ oelig œ Scaron Š scaron š Yuml Ÿ fnof ƒ circ ˆ tilde ˜ ensp \u2002 emsp \u2003 thinsp \u2009 zwnj \u200C zwj \u200D lrm \u200E rlm \u200F ndash – mdash — lsquo \u2018 rsquo \u2019 sbquo \u201A ldquo \u201C rdquo \u201D bdquo \u201E dagger † Dagger ‡ bull • hellip … permil ‰ prime ′ Prime ″ lsaquo ‹ rsaquo › oline ‾ frasl ⁄ euro € image ℑ weierp ℘ real ℜ trade ™ alefsym ℵ larr ← uarr ↑ rarr → darr ↓ harr ↔ crarr ↵ lArr ⇐ uArr ⇑ rArr ⇒ dArr ⇓ hArr ⇔ forall ∀ part ∂ exist ∃ empty ∅ nabla ∇ isin ∈ notin ∉ ni ∋ prod ∏ sum ∑ minus − lowast ∗ radic √ prop ∝ infin ∞ ang ∠ and ∧ or ∨ cap ∩ cup ∪ int ∫ there4 ∴ sim ∼ cong ≅ asymp ≈ ne ≠ equiv ≡ le ≤ ge ≥ sub ⊂ sup ⊃ nsub ⊄ sube ⊆ supe ⊇ oplus ⊕ otimes ⊗ perp ⊥ sdot ⋅ lceil ⌈ rceil ⌉ lfloor ⌊ rfloor ⌋ lang ⟨ rang ⟩ loz ◊ spades ♠ clubs ♣ hearts ♥ diams ♦ Alpha Α Beta Β Gamma Γ Delta Δ Epsilon Ε Zeta Ζ Eta Η Theta Θ Iota Ι Kappa Κ Lambda Λ Mu Μ Nu Ν Xi Ξ Omicron Ο Pi Π Rho Ρ Sigma Σ Tau Τ Upsilon Υ Phi Φ Chi Χ Psi Ψ Omega Ω alpha α beta β gamma γ delta δ epsilon ε zeta ζ eta η theta θ iota ι kappa κ lambda λ mu μ nu ν xi ξ omicron ο pi π rho ρ sigmaf ς sigma σ tau τ upsilon υ phi φ chi χ psi ψ omega ω thetasym ϑ upsih ϒ piv ϖ".split(
    " "
  );

/** HTML 4's named characters, which the format's texts are written with; no other name is known. */
const ENTITIES: ReadonlyMap<string, string> = new Map([
  ...LATIN.map((name, at): [string, string] => [
    name,
    String.fromCodePoint(FIRST_LATIN + at),
  ]),
  ...OTHERS.flatMap((name, at): [string, string][] =>
    at % 2 === 0 ? [[name, OTHERS[at + 1] ?? ""]] : []
  ),
]);
const ENTITY = /&(?<name>#x[0-9a-fA-F]{1,6}|#\d{1,7}|\w{1,20})?(?<end>;)?/gu;
const LAST_POINT = 0x10_ff_ff;

const characterOf = (name: string) => {
  if (!name.startsWith("#")) {
    return ENTITIES.get(name);
  }
  const point = name.startsWith("#x")
    ? Number.parseInt(name.slice(2), 16)
    : Number(name.slice(1));
  return point === 0 || point > LAST_POINT
    ? undefined
    : String.fromCodePoint(point);
};

/** `text` with its entities decoded; undefined for one that is not known or not ended. */
const decoded = (text: string): string | undefined => {
  let isKnown = true;
  const words = text.replaceAll(
    ENTITY,
    (whole, name: string | undefined, end: string | undefined) => {
      const character =
        name === undefined || end === undefined ? undefined : characterOf(name);
      isKnown &&= character !== undefined;
      return character ?? whole;
    }
  );
  return isKnown ? words : undefined;
};

/** The next piece: raw text, a comment, the end of an element, the start of one, or text. */
const PIECE =
  /<!\[CDATA\[(?<raw>[\s\S]*?)\]\]>|<!--(?<comment>[\s\S]*?)-->|<\/(?<closes>[\w:.-]+)\s*>|<(?<opens>[A-Za-z_][\w:.-]*)(?<attributes>(?:\s+[\w:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(?<empty>\/)?>|(?<text>[^<]+)/uy;
const ATTRIBUTE =
  /(?<name>[\w:-]+)\s*=\s*(?:"(?<two>[^"]*)"|'(?<one>[^']*)')/gu;

const attributesOf = (
  written: string
): ReadonlyMap<string, string> | Problem => {
  const attributes = new Map<string, string>();
  for (const { groups } of written.matchAll(ATTRIBUTE)) {
    const name = groups?.name ?? "";
    const value = decoded(groups?.two ?? groups?.one ?? "");
    if (value === undefined || attributes.has(name)) {
      return { problem: `the attribute ${name} is not written as XML` };
    }
    attributes.set(name, value);
  }
  return attributes;
};

/** The most nesting read. */
const DEEPEST = 200;

/** An element whose end has not come yet. */
interface Open {
  readonly tag: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: StorageNode[];
}

/** The tree of a storage-format text, or why it has none. */
export const storageTree = (
  storage: string
): readonly StorageNode[] | Problem => {
  const root: Open = { attributes: new Map(), children: [], tag: "" };
  const open = [root];
  let at = 0;
  while (at < storage.length) {
    PIECE.lastIndex = at;
    const groups = PIECE.exec(storage)?.groups;
    const parent = open.at(-1) ?? root;
    if (groups === undefined) {
      return { problem: "it is not written as XML" };
    }
    at = PIECE.lastIndex;
    const { closes, comment, empty, opens, raw, text } = groups;
    if (raw !== undefined) {
      parent.children.push({ as: "raw", text: raw });
      continue;
    }
    if (comment !== undefined) {
      parent.children.push({ as: "comment", text: comment });
      continue;
    }
    if (text !== undefined) {
      const words = decoded(text);
      if (words === undefined) {
        return { problem: "it has an & that begins no entity known here" };
      }
      parent.children.push({ as: "text", text: words });
      continue;
    }
    if (closes !== undefined) {
      if (open.length === 1 || parent.tag !== closes) {
        return { problem: `it ends <${closes}> where that is not open` };
      }
      open.pop();
      continue;
    }
    const attributes = attributesOf(groups.attributes ?? "");
    if ("problem" in attributes) {
      return attributes;
    }
    if (open.length > DEEPEST) {
      return { problem: "it has too much inside each other" };
    }
    const element: Open = { attributes, children: [], tag: opens ?? "" };
    parent.children.push(element);
    if (empty === undefined) {
      open.push(element);
    }
  }
  const left = open.at(-1);
  return open.length === 1 || left === undefined
    ? root.children
    : { problem: `it never ends <${left.tag}>` };
};
