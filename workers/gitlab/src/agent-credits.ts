// Copyright (c) 2026 T3 Tools Inc. (MIT, see ../NOTICE)
// From packages/source-control-core/src/server/mergeMessage.ts.
// By the domain: which accounts there are agents'.
const AGENT_ACCOUNTS = new Map([
  ["anthropic.com", ["noreply", "claude"]],
  ["openai.com", ["noreply", "codex"]],
  ["cursor.com", ["cursoragent"]],
  ["github.com", ["copilot", "noreply"]],
]);

// GitHub writes Copilot's trailer with its bot account's numbered noreply address.
const COPILOT_BOT_EMAIL = /^\d+\+copilot@users\.noreply\.github\.com$/u;

const GENERATED_BY_AGENT =
  /^(?:🤖\s*)?generated (?:with|by)\s+(?:claude(?: code)?|codex|cursor|github copilot|copilot|opencode|grok|antigravity)[.!]?$/iu;

const CO_AUTHOR_PREFIX = /^co-authored-by:/iu;

const isAgentAuthor = (text: string): boolean => {
  const prefix = CO_AUTHOR_PREFIX.exec(text);
  if (prefix === null || !text.endsWith(">")) {
    return false;
  }
  const emailStart = text.lastIndexOf("<");
  if (emailStart < prefix[0].length) {
    return false;
  }
  const email = text.slice(emailStart + 1, -1).toLowerCase();
  if (COPILOT_BOT_EMAIL.test(email)) {
    return true;
  }
  const at = email.lastIndexOf("@");
  const [account, domain] = [email.slice(0, at), email.slice(at + 1)];
  if (at === -1 || AGENT_ACCOUNTS.get(domain)?.includes(account) !== true) {
    return false;
  }
  // GitHub's generic noreply address is also used by people; require Copilot's name.
  return (
    domain !== "github.com" ||
    account !== "noreply" ||
    /^(?:github )?copilot$/iu.test(
      text.slice(prefix[0].length, emailStart).trim()
    )
  );
};

export const removeAgentCredits = (message: string): string => {
  let fence: string | undefined;
  let removed = false;
  const lines = message.split(/(?<=\n)/u).filter((rawLine) => {
    const line = rawLine.replace(/\r?\n$/u, "");
    if (/^(?: {4}|\t)/u.test(line)) {
      return true;
    }
    const delimiter =
      /^ {0,3}(?<marker>`{3,}|~{3,})(?<remainder>[^\r\n]*)$/u.exec(line);
    const marker = delimiter?.groups?.marker;
    const remainder = delimiter?.groups?.remainder ?? "";
    if (marker !== undefined) {
      if (fence === undefined) {
        if (marker.startsWith("~") || !remainder.includes("`")) {
          fence = marker;
        }
      } else if (
        marker.startsWith(fence.charAt(0)) &&
        marker.length >= fence.length &&
        /^[ \t]*$/u.test(remainder)
      ) {
        fence = undefined;
      }
      return true;
    }
    if (fence !== undefined) {
      return true;
    }
    const text = line.trim().replace(/^(?:[-*]\s+)/u, "");
    if (!isAgentAuthor(text)) {
      const footer = text.replaceAll(
        /\[(?<label>[^[\]\r\n]+)\]\(https:\/\/(?:claude\.ai|claude\.com|www\.anthropic\.com|chatgpt\.com|openai\.com|cursor\.com|github\.com|opencode\.ai|x\.ai|antigravity\.google)(?:\/[^\s)[\]]*)?\)/giu,
        "$<label>"
      );
      if (!GENERATED_BY_AGENT.test(footer)) {
        return true;
      }
    }
    removed = true;
    return false;
  });
  if (!removed) {
    return message;
  }
  while (lines.length > 1 && /^[ \t]*\r?\n?$/u.test(lines.at(-1) ?? "")) {
    lines.pop();
  }
  return lines.join("").replace(/\r?\n$/u, "");
};
