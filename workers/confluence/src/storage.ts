// Confluence's storage format (XHTML with ac: and ri: elements) to and from plain text. Writing:
// blank (or whitespace-only) lines part paragraphs, line breaks stay, everything escaped,
// characters XML forbids dropped. Reading: block elements and line breaks become new lines, list
// items bullets, a table row one line with its cells parted by bars; a block macro's parameters
// are dropped and its body kept, code and link text included; inline pieces (a status, a Jira
// issue, a mention, a link to a page or a file, a date, an emoji) read as what they show, in their
// line; a task starts with [x] when it is done and [ ] when it is open; entities decoded. Formatting is not kept. matchText is the page's text as Confluence matches
// an inline comment's selection against it.

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

// Control characters XML 1.0 refuses, as pasted terminal output carries, and U+FFFE and U+FFFF,
// which are not characters at all.
// oxlint-disable-next-line no-control-regex -- matching control characters is the point
const FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu;

/** Plain text as a storage-format body. */
export const textToStorage = (text: string) =>
  text
    .replaceAll(FORBIDDEN, "")
    .replaceAll("\r\n", "\n")
    .split(/\n(?:[ \t]*\n)+/u)
    .filter((paragraph) => paragraph.trim() !== "")
    .map(
      (paragraph) =>
        `<p>${paragraph.split("\n").map(escape).join("<br />")}</p>`
    )
    .join("");

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  hellip: "…",
  ldquo: "\u201C",
  lsquo: "\u2018",
  mdash: "—",
  nbsp: " ",
  ndash: "–",
  rdquo: "\u201D",
  rsquo: "\u2019",
  quot: '"',
};

// `nbsp` as a plain space for reading; kept as U+00A0 where the exact text matters.
const decode = (text: string, nbsp = " ") =>
  text.replaceAll(
    /&(?<name>#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu,
    (whole, name: string) => {
      if (!name.startsWith("#")) {
        return name.toLowerCase() === "nbsp"
          ? nbsp
          : (ENTITIES[name.toLowerCase()] ?? whole);
      }
      const hex = name[1] === "x" || name[1] === "X";
      const point = hex
        ? Number.parseInt(name.slice(2), 16)
        : Number(name.slice(1));
      // A number past Unicode is left as written.
      return point <= 0x10_ff_ff ? String.fromCodePoint(point) : whole;
    }
  );

// A link with no text of its own reads as what it points to: a page's or blog post's title, a
// file's name, a person as @ and their account id (their name is not in the storage), a space's key.
const linkText = (link: string) => {
  if (/<ac:(?:plain-text-)?link-body\b/iu.test(link)) {
    return link;
  }
  const attribute = (name: string) =>
    new RegExp(`ri:${name}="(?<value>[^"]*)"`, "iu").exec(link)?.groups?.value;
  const user = attribute("account-id") ?? attribute("userkey");
  return (
    attribute("content-title") ??
    attribute("filename") ??
    (user === undefined ? undefined : `@${user}`) ??
    attribute("space-key") ??
    ""
  );
};

/** A macro's parameter, by name. */
const parameter = (macro: string, name: string) =>
  new RegExp(
    `<ac:parameter\\b[^>]*ac:name="${name}"[^>]*>(?<value>[\\s\\S]*?)</ac:parameter>`,
    "iu"
  ).exec(macro)?.groups?.value ?? "";

// Macros that sit inside a line, read as what they show: a status lozenge its title, a Jira
// issue its key, an anchor nothing.
const INLINE_MACRO =
  /<ac:structured-macro\b[^>]*ac:name="(?<name>status|jira|anchor)"[^>]*>[\s\S]*?<\/ac:structured-macro>/giu;
const inlineMacro = (macro: string, name: string) => {
  if (name === "status") {
    return parameter(macro, "title");
  }
  return name === "jira" ? parameter(macro, "key") : "";
};

/**
 * An emoji as its character; one without, such as a site's own, by its short name, and one written
 * before Confluence kept either by its old name, `:tick:` or `:cross:`.
 */
const emoji = (tag: string) => {
  const attribute = (name: string) =>
    new RegExp(`ac:${name}="(?<value>[^"]+)"`, "iu").exec(tag)?.groups?.value;
  const name = attribute("name");
  return (
    attribute("emoji-fallback") ??
    attribute("emoji-shortname") ??
    (name === undefined ? "" : `:${name}:`)
  );
};

/** What the parts of a line show: inline macros, links, dates and emoticons as their text. */
const inline = (storage: string) =>
  storage
    .replaceAll(INLINE_MACRO, (macro, name: string) =>
      inlineMacro(macro, name.toLowerCase())
    )
    .replaceAll(/<ac:link\b[^>]*>[\s\S]*?<\/ac:link>/giu, linkText)
    .replaceAll(/<ac:link\b[^>]*\/>/giu, linkText)
    .replaceAll(
      /<time\b[^>]*datetime="(?<date>[^"]*)"[^>]*\/?>(?:<\/time>)?/giu,
      "$<date>"
    )
    .replaceAll(/<ac:emoticon\b[^>]*>/giu, emoji);

// CDATA is text as written: escaped, so the tags removed after and the entities decoded at the
// end leave it as it was.
const cdata = (storage: string) =>
  storage.replaceAll(/<!\[CDATA\[(?<raw>[\s\S]*?)\]\]>/gu, (_, raw: string) =>
    raw.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  );

const SETTINGS = [
  // A macro's parameters and a task's id are settings, not text. So is its status where the page's own
  // words are counted; storageToText has said it by then.
  /<ac:parameter\b[^>]*>[\s\S]*?<\/ac:parameter>/giu,
  /<ac:task-(?:id|status|uuid)\b[^>]*>[\s\S]*?<\/ac:task-(?:id|status|uuid)>/giu,
];

// A task's status, and what parts it from the words of its body.
const TASK_STATUS =
  /<ac:task-status\b[^>]*>\s*(?<status>complete|incomplete)\s*<\/ac:task-status>\s*(?:<ac:task-body\b[^>]*>\s*(?:<p\b[^>]*>)?)?/giu;

const BLOCK =
  /<\/?(?:p|div|h[1-6]|tr|table|tbody|thead|ul|ol|li|blockquote|pre|ac:structured-macro|ac:rich-text-body|ac:task|ac:task-list|ac:task-body|ac:plain-text-body)\b[^>]*>/giu;

/**
 * The text Confluence matches an inline comment's selection against: entities decoded with a
 * no-break space kept as U+00A0, a new line at every block so a selection stays within one, and
 * nothing added: no bullets or bars, no placeholders, no code, no macro settings.
 */
export const matchText = (storage: string) => {
  let text = storage
    .replaceAll(
      /<ac:plain-text-body\b[^>]*>[\s\S]*?<\/ac:plain-text-body>/giu,
      "\n"
    )
    .replaceAll(/<ac:placeholder\b[^>]*>[\s\S]*?<\/ac:placeholder>/giu, "");
  for (const setting of SETTINGS) {
    text = text.replaceAll(setting, "");
  }
  return decode(
    inline(cdata(text))
      .replaceAll(/<br\s*\/?>/giu, "\n")
      .replaceAll(BLOCK, "\n")
      .replaceAll(/<t[dh]\b[^>]*>/giu, "\n")
      .replaceAll(/<[^>]+>/gu, ""),
    "\u00A0"
  );
};

/** The text of a storage-format body. */
export const storageToText = (storage: string) => {
  let text = inline(cdata(storage)).replaceAll(
    TASK_STATUS,
    (_, status: string) =>
      status.toLowerCase() === "complete" ? "[x] " : "[ ] "
  );
  for (const setting of SETTINGS) {
    text = text.replaceAll(setting, "");
  }
  return decode(
    text
      // A list item's or a cell's paragraph stays on its bullet's or its cell's line.
      .replaceAll(/(?<open><(?:li|td|th)\b[^>]*>)\s*<p\b[^>]*>/giu, "$<open>")
      .replaceAll(/<\/p>\s*(?<close><\/(?:li|td|th)>)/giu, "$<close>")
      .replaceAll(/<br\s*\/?>/giu, "\n")
      .replaceAll(/<li\b[^>]*>/giu, "\n- ")
      // A row is one line, its cells parted by bars; rows follow each other without a gap.
      .replaceAll(/<tr\b[^>]*>/giu, "\n")
      .replaceAll(/<\/tr>/giu, "")
      .replaceAll(/<\/t[dh]>[ \t]*<t[dh]\b[^>]*>/giu, " | ")
      .replaceAll(/<\/?t[dh]\b[^>]*>/giu, "")
      .replaceAll(
        /<\/?(?:p|div|h[1-6]|table|ul|ol|blockquote|pre|ac:structured-macro|ac:rich-text-body|ac:task)\b[^>]*>/giu,
        "\n"
      )
      .replaceAll(/<[^>]+>/gu, "")
  )
    .replaceAll(/[ \t]+\n/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
};

/** What a search answers, as text: Confluence marks the words that matched, and the marks are none. */
export const foundText = (found: string) =>
  storageToText(found.replaceAll(/@@@(?:end)?hl@@@/gu, ""));

/** A title a search answers: nothing in it is markup but those marks, so a bare `<…>` stays. */
export const foundTitle = (found: string) =>
  decode(found.replaceAll(/@@@(?:end)?hl@@@/gu, ""));
