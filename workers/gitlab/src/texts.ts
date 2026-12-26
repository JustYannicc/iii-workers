// What GitLab reads out of a text beyond its words: commands it carries out (quick actions), the
// people it tells, and the issues it closes. Pure, so a line and a contract's check share it.

/** The function that does what a command does, for the commands one of ours covers. */
const INSTEAD = new Map(
  Object.entries({
    approve: "gitlab::mr::approve",
    assign: "gitlab::issue::edit or gitlab::mr::edit",
    assign_reviewer: "gitlab::mr::edit",
    close: "gitlab::issue::close or gitlab::mr::edit",
    confidential: "gitlab::issue::edit",
    draft: "gitlab::mr::edit",
    due: "gitlab::issue::edit",
    label: "gitlab::issue::edit or gitlab::mr::edit",
    merge: "gitlab::mr::merge",
    milestone: "gitlab::issue::edit",
    ready: "gitlab::mr::edit",
    rebase: "gitlab::mr::rebase",
    reassign: "gitlab::issue::edit or gitlab::mr::edit",
    reassign_reviewer: "gitlab::mr::edit",
    remove_due_date: "gitlab::issue::edit",
    remove_milestone: "gitlab::issue::edit",
    reopen: "gitlab::issue::edit or gitlab::mr::edit",
    request_review: "gitlab::mr::edit",
    run_pipeline: "gitlab::pipeline::run",
    title: "gitlab::issue::edit or gitlab::mr::edit",
    unapprove: "gitlab::mr::approve",
    unassign: "gitlab::issue::edit or gitlab::mr::edit",
    unlabel: "gitlab::issue::edit or gitlab::mr::edit",
  })
);

/** What GitLab starts no pipeline for, in a commit's message: lib/gitlab/ci/pipeline/chain/skip.rb. */
const SKIPS_CI = /\[(?:ci[ _-]skip|skip[ _-]ci)\]/iu;
/** A variable of a template, which GitLab leaves out where it has nothing to put there. */
const VARIABLE = /%\{[^}]*\}/gu;
/** Whether a template has it in it, also once its variables are empty. */
export const skipsCi = (text = "") =>
  SKIPS_CI.test(text) || SKIPS_CI.test(text.replaceAll(VARIABLE, ""));

/** Ruby's blanks, which are not JavaScript's: GitLab takes a description of nothing else for none. */
const BLANK = /^\p{White_Space}*$/u;
export const isBlank = (text: string | undefined): text is undefined =>
  text === undefined || BLANK.test(text);

/** A fenced block of code opened and closed at the start of a line, which GitLab runs nothing in. */
const CODE = /^```[\w+.-]*[ \t]*\n(?:(?![ \t]*```)[^\n]*\n)*```[ \t]*$/gmu;

/**
 * What can end a block sooner than its closing fence, or open one that is not seen here: another
 * fence, HTML, a quote over several lines, front matter, or a line end only JavaScript knows.
 */
const UNSURE = /```|~~~|^[ \t]*(?:<|>>>|---|\+\+\+|;;;|:::)/mu;
const OTHER_LINE_END = /[\u2028\u2029]/u;

/** The text without its blocks of code; all of it when which lines they hold is not certain. */
const outsideCode = (text: string) => {
  const rest = text.replaceAll(CODE, "");
  return UNSURE.test(rest) || OTHER_LINE_END.test(text) ? text : rest;
};

/** A slash at the very start of a line, one word, then a blank or the line's end. */
const COMMAND = /^\/(?<word>[\p{L}\p{M}\p{N}_-]+)(?=\s|$)/mu;

/**
 * Why a text may not be sent: GitLab carries out a line such as `/merge` in a comment or a
 * description, which the person approving a comment did not agree to. As GitLab's own extractor
 * (lib/gitlab/quick_actions/extractor.rb) reads it: every carriage return dropped first, the slash
 * in the first column, any case, nothing in a block of code. A line in a quote that begins with
 * its `>` passes; HTML, inline code and a quote's later lines without one are refused though
 * GitLab may skip them.
 */
export const quickActionIn = (text: string | undefined): string | undefined => {
  const word = COMMAND.exec(outsideCode((text ?? "").replaceAll("\r", "")))
    ?.groups?.word;
  if (word === undefined) {
    return undefined;
  }
  const name = word.toLowerCase();
  const instead = INSTEAD.get(name);
  return instead === undefined
    ? "a line of the text begins with a slash and a word, which GitLab may carry out as a command: use the function that does it, or put a blank before the slash"
    : `a line of the text begins with /${name}, which GitLab carries out as a command: use ${instead}`;
};

/**
 * Every name HTML has for a character that can be part of a name here, or of how one is written: nine
 * of its 2,125 (https://html.spec.whatwg.org/entities.json, which no longer changes), beside `amp`.
 */
const CALLED = new Map(
  Object.entries({
    UnderBar: "_",
    bsol: "\\",
    commat: "@",
    fjlig: "fj",
    lowbar: "_",
    num: "#",
    percnt: "%",
    period: ".",
    sol: "/",
  })
);
const NAMES = [...CALLED.keys()].join("|");
/** A character by its number or by one of those names, or after the backslash that Markdown drops. */
const WRITTEN = new RegExp(
  String.raw`&#x(?<hex>[0-9a-f]+);?|&#(?<decimal>\d+);?|&(?<called>${NAMES})\b;?|\\(?<plain>[!-/:-@[-\u0060{-~])`,
  "giu"
);

/** A letter, a sign or a digit in a link's address, by its number: GitLab reads `%40ada` as `@ada`. */
const IN_ADDRESS = /%(?<code>[0-7][0-9a-f])/giu;
const readAddress = (text: string) =>
  text.replaceAll(IN_ADDRESS, (_, code: string) =>
    String.fromCodePoint(Number.parseInt(code, 16))
  );

/**
 * In HTML some names of characters need no `;`, and none of those is a letter or digit of ASCII. Looked
 * for once every @ is read, since that may itself be written as a character or in an address.
 */
const BEFORE_AT = /&[a-z]{2,6}\d{0,2}(?=@)/giu;

/** The text as GitLab shows it, as far as a name in it goes. */
const shown = (text: string) =>
  text.replaceAll(
    WRITTEN,
    (
      written: string,
      hex?: string,
      decimal?: string,
      called?: string,
      plain?: string
    ) => {
      if (hex === undefined && decimal === undefined) {
        return plain ?? CALLED.get(called ?? "") ?? written;
      }
      const code =
        hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
      return code <= 0x10_ff_ff ? String.fromCodePoint(code) : written;
    }
  );

/** An @, or a character by its number or by one of those names, with its `;` or without. */
const MAY_NAME = new RegExp(
  String.raw`@|&#x?[0-9a-f]|%[0-9a-f]{2}|&(?:${NAMES})`,
  "iu"
);
/** An `&` written by its own name, once or over and over: what follows it may read as one again. */
const AMPERSANDS = /&(?:amp;?)+/giu;

/**
 * Whether a text may name somebody: any @, and any character given by its number or by a name HTML has
 * for it, in the text or in an address, which may be one or a letter of a name. More than GitLab reads
 * as a name, for what may name nobody at all.
 */
export const mayName = (text: string | undefined) =>
  MAY_NAME.test((text ?? "").replaceAll(AMPERSANDS, "&"));

const MENTION = /(?<![A-Za-z0-9])@[\p{L}\p{N}_][\p{L}\p{N}_./-]*/gu;

/** The text as GitLab shows it, and as it reads the addresses in that. */
const asShown = (text: string) => {
  const seen = shown(text);
  return [seen, readAddress(seen)].map((one) => one.replaceAll(BEFORE_AT, " "));
};

/**
 * Everyone a text may mention, each once, as `@name`, as it is written and as GitLab shows it; also
 * a group, and `@all`.
 */
export const mentionsIn = (text: string | undefined) => [
  ...new Set(
    [text ?? "", ...asShown(text ?? "")].flatMap((one) =>
      Array.from(one.matchAll(MENTION), ([mention]) =>
        mention.replace(/[./-]+$/u, "")
      )
    )
  ),
];

/** An issue as GitLab reads one (app/models/issue.rb): its address, `#4`, `team/engine#4`, `[issue:4]`, `KEY-4`. */
const ISSUE = String.raw`(?:https?:\/\/[^\s>]+?\/(?:issues|work_items)(?:\/incident)?\/\d+|[\w./-]*#\d+|\[(?:issue|work_item):[\w./-]*\d+\]|[A-Z][A-Z0-9_]+-\d+)`;
/** What may stand among them: any address, after which GitLab goes on reading issues. */
const REFERENCE = String.raw`(?:https?:\/\/[^\s>]+|${ISSUE})`;
/** GitLab's default closing words, before one issue or several, on one line or the next. */
const CLOSING = new RegExp(
  String.raw`\b(?:clos(?:e[sd]?|ing)|fix(?:e[sd]|ing)?|resolv(?:e[sd]?|ing)|implement(?:s|ed|ing)?):?\s+(?<issues>(?:(?:issues?\s+)?${REFERENCE}(?:\s*,?\s+and\s+|\s*,?\s*)?)+)`,
  "giu"
);
const ONE_ISSUE = new RegExp(ISSUE, "gu");

/**
 * The issues a commit message or a description closes once it is on the default branch. GitLab looks for
 * the closing words in the text as it is written, and reads only what follows them as it shows it.
 */
export const closesIn = (text: string | undefined) => [
  ...new Set(
    [...(text ?? "").matchAll(CLOSING)].flatMap(({ groups }) =>
      asShown(groups?.issues ?? "").flatMap((one) =>
        Array.from(one.matchAll(ONE_ISSUE), ([issue]) => issue)
      )
    )
  ),
];
