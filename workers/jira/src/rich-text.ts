// Plain text to Atlassian Document Format, with mentions. Jira's own wiki markup names a person
// as [~accountid:<account id>]; written that way in a description, a comment or a worklog's
// comment, it becomes a mention, which notifies the person as one typed in Jira does. Reading
// back, fromAdf shows a mention as the @name Jira shows.
import { toAdf } from "atlassian";

const MENTION = /\[~accountid:(?<id>[A-Za-z0-9:_-]{1,128})\]/gu;

interface Inline {
  readonly type: string;
  readonly text?: string;
  readonly attrs?: { readonly id: string };
}

// A text node split around its mentions; other nodes as they are.
const withMentions = (node: Inline): Inline[] => {
  if (node.text === undefined) {
    return [node];
  }
  const parts: Inline[] = [];
  let from = 0;
  for (const match of node.text.matchAll(MENTION)) {
    if (match.index > from) {
      parts.push({ text: node.text.slice(from, match.index), type: "text" });
    }
    parts.push({ attrs: { id: match.groups?.id ?? "" }, type: "mention" });
    from = match.index + match[0].length;
  }
  if (from < node.text.length) {
    parts.push({ text: node.text.slice(from), type: "text" });
  }
  return parts;
};

/** The account ids `text` mentions, as they are written, as often as they are. */
export const mentionedIn = (text: string): readonly string[] =>
  Array.from(text.matchAll(MENTION), ({ groups }) => groups?.id ?? "");

/** An ADF document holding `text`, its [~accountid:…] written as mentions. */
export const textToAdf = (text: string) => {
  const document = toAdf(text);
  return {
    ...document,
    content: document.content.map((paragraph) => ({
      ...paragraph,
      content: paragraph.content.flatMap(withMentions),
    })),
  };
};
