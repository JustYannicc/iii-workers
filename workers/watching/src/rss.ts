import { SaxesParser } from "saxes";
import type { SaxesTagNS } from "saxes";

const namespaces = new Set([
  "https://podcastindex.org/namespace/1.0",
  "https://github.com/Podcastindex-org/podcast-namespace/blob/main/docs/1.0.md",
]);

interface Element {
  readonly tag: SaxesTagNS;
  readonly children: Element[];
  text: string;
}

const invalid = (): never => {
  throw new Error("Invalid RSS");
};

// Keep only the RSS tree down to item fields. Never load external entities or follow links.
const documentRoot = (xml: string) => {
  const parser = new SaxesParser({ xmlns: true });
  const stack: Element[] = [];
  let root: Element | undefined;
  let count = 0;
  parser.on("doctype", invalid);
  parser.on("opentag", (tag) => {
    count += 1;
    if (stack.length >= 32 || count > 16_384) {
      invalid();
    }
    const node: Element = { children: [], tag, text: "" };
    if (stack.length === 0) {
      root = node;
    } else if (stack.length < 5) {
      stack.at(-1)?.children.push(node);
    }
    stack.push(node);
  });
  const append = (value: string) => {
    const node = stack.at(-1);
    if (node !== undefined) {
      node.text += value;
    }
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    stack.pop();
  });
  parser.write(xml).close();
  return root ?? invalid();
};

const named = (parent: Element, name: string, podcast = false) =>
  parent.children.filter(
    ({ tag: { local, uri } }) =>
      local === name && (podcast ? namespaces.has(uri) : uri === "")
  );

const field = (parent: Element, name: string, podcast = false) => {
  const matches = named(parent, name, podcast);
  const [node] = matches;
  if (matches.length > 1 || (node?.children.length ?? 0) > 0) {
    invalid();
  }
  return node?.text.trim() ?? "";
};

// Only report simple HTTPS references. Any consumer still needs its own fetch policy.
const resources = (parent: Element, name: string) =>
  named(parent, name, name !== "enclosure").flatMap(({ tag }) => {
    const type = tag.attributes.type?.value.trim() ?? "";
    const url = tag.attributes.url?.value.trim() ?? "";
    if (!type || !/^https:\/\/[^\s?#\\]+$/iu.test(url)) {
      return [];
    }
    const link = URL.parse(url);
    if (link?.protocol !== "https:" || link.username || link.password) {
      return [];
    }
    return [{ type, url: link.href }];
  });

const episode = (item: Element) => ({
  chapters: resources(item, "chapters"),
  enclosures: resources(item, "enclosure"),
  guid: field(item, "guid"),
  title: field(item, "title"),
  transcripts: resources(item, "transcript"),
});

export const readRss = (xml: string) => {
  const root = documentRoot(xml);
  const channels = named(root, "channel");
  const [channel] = channels;
  if (
    root.tag.uri !== "" ||
    root.tag.name !== "rss" ||
    root.tag.attributes.version?.value !== "2.0" ||
    channels.length !== 1 ||
    !channel
  ) {
    return invalid();
  }
  const title = field(channel, "title");
  const guid = field(channel, "guid", true).toLowerCase();
  const medium = field(channel, "medium", true) || "podcast";
  if (
    !title ||
    title.length > 1024 ||
    medium.length > 64 ||
    (guid &&
      !/^[\da-f]{8}-[\da-f]{4}-5[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u.test(
        guid
      ))
  ) {
    return invalid();
  }
  return {
    guid,
    items: named(channel, "item").map(episode),
    medium,
    title,
  };
};
