// Names and sentences a person can read, made from the engine's ids and descriptions.
import { SERVICES } from "service-logos/services";

const titles: Readonly<Record<string, { readonly title: string }>> = SERVICES;

const SPELLED = new Map([
  ["ade", "ADE"],
  ["api", "API"],
  ["aws", "AWS"],
  ["http", "HTTP"],
  ["id", "ID"],
  ["iii", "iii"],
  ["mcp", "MCP"],
  ["npm", "npm"],
  ["pdf", "PDF"],
  ["ui", "UI"],
  ["url", "URL"],
]);

const capital = (word: string) =>
  `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

const wordsOf = (id: string) =>
  id.split(/[-_\s]+/u).filter((word) => word !== "");

const known = (id: string) =>
  Object.hasOwn(titles, id) ? titles[id]?.title : undefined;

/** An app's name as a title: `google-calendar` is Google Calendar, `github-runner` GitHub Runner. */
export const appTitle = (name: string): string =>
  known(name) ??
  wordsOf(name)
    .map((word) => known(word) ?? SPELLED.get(word) ?? capital(word))
    .join(" ");

/** Words as a sentence begins: `check-all` is Check all. */
export const sentenceCase = (id: string): string =>
  capital(
    wordsOf(id)
      .map((word) => SPELLED.get(word) ?? word)
      .join(" ")
  );

/** The parts of a function's id after its worker: `connect::accounts::list` has two. */
const partsOf = (functionId: string) => functionId.split("::").slice(1);

/** A function as a title: `connect::accounts::check-all` is "Accounts: check all". */
export const functionTitle = (functionId: string): string => {
  const parts = partsOf(functionId);
  const last = parts.at(-1) ?? functionId;
  const group = parts.slice(0, -1).map(sentenceCase).join(", ");
  return group === ""
    ? sentenceCase(last)
    : `${group}: ${sentenceCase(last).replace(/^[A-Z](?=[a-z\s])/u, (first) => first.toLowerCase())}`;
};

/**
 * An event as a title: `connect::accounts::on-changed` is "Accounts changed". One word alone says
 * whose it is: `secrets::on-changed` is "Secrets changed".
 */
export const eventTitle = (functionId: string): string => {
  const parts = partsOf(functionId);
  const last = parts.at(-1) ?? functionId;
  if (!last.startsWith("on-")) {
    return functionTitle(functionId);
  }
  const said = sentenceCase([...parts.slice(0, -1), last.slice(3)].join(" "));
  return said.includes(" ")
    ? said
    : `${appTitle(functionId.split("::")[0] ?? "")} ${said.toLowerCase()}`;
};

/** The first sentence of a description, without what follows it. */
export const firstSentence = (text: string): string => {
  const line = text.trim().split(/\n\s*\n/u)[0] ?? "";
  const plain = line.replaceAll(/\s+/gu, " ");
  return /^.*?[.!?](?=\s+[A-Z`{(]|$)/u.exec(plain)?.[0] ?? plain;
};
