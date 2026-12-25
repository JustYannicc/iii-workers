// What a storage-format text may hold for a person to be told of it: each element, each attribute
// and what its value may be, each macro with its parameters. This is the list a reader checks. What
// is not on it is named in the line as something it cannot show (storage-holds.ts), so a new macro of
// Confluence's is, too.

const NUMBER = /^\d{1,5}(?:\.\d{1,20})?(?:px|%)?$/u;
const YES_NO = /^(?:true|false)$/u;
/** An id a machine wrote: no words fit in it. */
export const ID = /^[0-9a-f-]{1,64}$/u;
/** A colour or a kind, one plain word. */
const COLOUR = /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,20}|rgb\([\d, ]{5,20}\))$/u;
const WHERE =
  /^(?:default|wide|full-width|center|left|right|align-start|align-end|wrap-left|wrap-right)$/u;

/** How things look, and the ids machines keep on them: by attribute, what its value may be. */
export const LOOKS: ReadonlyMap<string, RegExp> = new Map([
  ["ac:align", WHERE],
  ["ac:border", YES_NO],
  ["ac:breakout-mode", WHERE],
  ["ac:breakout-width", NUMBER],
  ["ac:card-appearance", /^(?:inline|block|embed)$/u],
  ["ac:custom-width", YES_NO],
  ["ac:height", NUMBER],
  ["ac:layout", WHERE],
  ["ac:local-id", ID],
  ["ac:macro-id", ID],
  ["ac:original-height", NUMBER],
  ["ac:original-width", NUMBER],
  ["ac:ref", ID],
  ["ac:schema-version", NUMBER],
  ["ac:thumbnail", YES_NO],
  [
    "ac:type",
    /^(?:fixed-width|single|two_equal|two_left_sidebar|two_right_sidebar|three_equal|three_with_sidebars)$/u,
  ],
  ["ac:width", NUMBER],
  [
    "class",
    /^(?:(?:wrapped|fixed-table|relative-table|confluenceTable|confluenceTd|confluenceTh|auto-cursor-target|numberingColumn) ?)+$/u,
  ],
  ["colspan", NUMBER],
  ["data-card-appearance", /^(?:inline|block|embed)$/u],
  ["data-highlight-colour", COLOUR],
  ["data-layout", WHERE],
  ["data-table-display-mode", /^(?:default|fixed)$/u],
  ["data-table-width", NUMBER],
  ["local-id", ID],
  ["ri:version-at-save", NUMBER],
  ["rowspan", NUMBER],
  ["start", NUMBER],
  [
    "style",
    /^(?:\s*(?:(?:text-align|vertical-align|text-decoration): ?[a-z-]{1,20}|(?:width|height|min-width|max-width): ?\d{1,5}(?:\.\d{1,20})?(?:px|em|%)|margin-left: ?(?:\d{1,3}(?:\.\d{1,20})?px|[1-4]?\d(?:\.\d{1,20})?(?:em|%))|(?:background-)?color: ?(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,20}|rgb\([\d, ]{5,20}\)|var\(--ds-[a-z0-9.-]{1,60},? ?#?[0-9a-fA-F]{0,8}\))) *(?:;|$))+\s*$/u,
  ],
]);

export const BLOCKS = new Set([
  "blockquote",
  "colgroup",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ol",
  "p",
  "pre",
  "table",
  "tbody",
  "tfoot",
  "thead",
  "tr",
  "ul",
  "ac:layout",
  "ac:layout-cell",
  "ac:layout-section",
  "ac:task-list",
]);
export const INLINE = new Set([
  "ac:inline-comment-marker",
  "b",
  "code",
  "del",
  "em",
  "i",
  "ins",
  "s",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "u",
]);

/** A macro whose parameters and body are all known: which are said, and how the others may read. */
interface Macro {
  readonly body: "none" | "plain" | "rich";
  readonly looks: Readonly<Record<string, RegExp>>;
  /** The parameters whose words are said, in this order. */
  readonly said: readonly string[];
  /** What stands before its words, where they would not tell what it is. */
  readonly is?: string;
  /** Parameters it is nothing without. */
  readonly needs?: readonly string[];
}
const TOKEN = /^[\w+#-]{1,30}$/u;
const BOX: Macro = {
  body: "rich",
  looks: { icon: YES_NO },
  said: ["title"],
};
export const MACROS: ReadonlyMap<string, Macro> = new Map<string, Macro>([
  ["anchor", { body: "none", is: "anchor", looks: {}, said: [""] }],
  [
    "code",
    {
      body: "plain",
      looks: {
        breakoutMode: WHERE,
        breakoutWidth: NUMBER,
        collapse: YES_NO,
        firstline: NUMBER,
        language: TOKEN,
        linenumbers: YES_NO,
        theme: TOKEN,
      },
      said: ["title"],
    },
  ],
  ["expand", { ...BOX, looks: { breakoutWidth: NUMBER } }],
  ["info", BOX],
  [
    "jira",
    {
      body: "none",
      is: "Jira issue",
      looks: { serverId: ID },
      needs: ["key"],
      said: ["key", "server"],
    },
  ],
  ["noformat", { body: "plain", looks: { nopanel: YES_NO }, said: ["title"] }],
  ["note", BOX],
  [
    "panel",
    {
      ...BOX,
      looks: {
        bgColor: COLOUR,
        borderColor: COLOUR,
        borderStyle: TOKEN,
        borderWidth: NUMBER,
        titleBGColor: COLOUR,
        titleColor: COLOUR,
      },
    },
  ],
  [
    "status",
    {
      body: "none",
      is: "status",
      looks: { colour: COLOUR, subtle: YES_NO },
      said: ["title"],
    },
  ],
  ["tip", BOX],
  [
    "toc",
    {
      body: "none",
      is: "table of contents",
      looks: {
        absoluteUrl: YES_NO,
        maxLevel: NUMBER,
        minLevel: NUMBER,
        outline: YES_NO,
        printable: YES_NO,
        style: TOKEN,
        type: TOKEN,
      },
      said: [],
    },
  ],
  ["warning", BOX],
]);

/** The attributes of `element` that are neither a known look nor among `said`. */
export const strangeOn = (
  attributes: ReadonlyMap<string, string>,
  said: readonly string[] = []
) =>
  [...attributes].filter(
    ([name, value]) =>
      !said.includes(name) && LOOKS.get(name)?.test(value) !== true
  );

export const MACRO = "ac:structured-macro";
/** The parts a macro is made of: its text without formatting, and its text with it. */
export const PLAIN_BODIES = new Set([
  "ac:plain-text-body",
  "ac:plain-text-link-body",
]);
export const RICH_BODIES = new Set(["ac:link-body", "ac:rich-text-body"]);
