// What a storage-format text says, for the person asked about it: all its words, where its links
// lead, whom it mentions, and that a picture stands there. What storage-known.ts lists is said as
// readers see it. Anything else is said as what it is, in brackets, with every word in it, and handed
// back besides, for the line to name (storage-holds.ts): it could be a macro that shows another page.
import {
  BLOCKS,
  ID,
  INLINE,
  MACRO,
  MACROS,
  PLAIN_BODIES,
  RICH_BODIES,
  strangeOn,
} from "./storage-known.ts";
import { isElement } from "./storage-tree.ts";
import type { StorageElement, StorageNode } from "./storage-tree.ts";

export interface Read {
  readonly words: string;
  /** How many pictures it shows, which a line can only count. */
  readonly pictures: number;
  /** The elements that are not what storage-known.ts lists. */
  readonly unknown: ReadonlySet<StorageElement>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/u;

/** Thrown inside this file only, and caught where an element is read: it is not a known one. */
class UnknownError extends Error {
  override name = "UnknownError";
}
const refuse = (what: string): never => {
  throw new UnknownError(what);
};

/** The attributes that say something, by name; one that is neither said nor a known look is not known. */
const heldBy = (
  { attributes, tag }: StorageElement,
  ...said: readonly string[]
) => {
  const [strange] = strangeOn(attributes, said);
  if (strange !== undefined) {
    refuse(`<${tag}> with ${strange[0]}`);
  }
  return (name: string) => attributes.get(name);
};

const isSpace = (node: StorageNode) =>
  !isElement(node) && node.text.trim() === "";

/** The elements inside one that may hold nothing but elements. */
const elementsIn = ({ children, tag }: StorageElement) =>
  children.flatMap((child) => {
    if (isElement(child)) {
      return [child];
    }
    return isSpace(child) ? [] : refuse(`<${tag}> with words of its own`);
  });

/** The text of an element that may hold nothing but text. */
const textIn = ({ children, tag }: StorageElement) =>
  children
    .map((child) =>
      isElement(child) || child.as === "comment"
        ? refuse(`<${tag}> with more than text`)
        : child.text
    )
    .join("");

const nothingIn = (element: StorageElement) =>
  element.children.every(isSpace)
    ? ""
    : refuse(`<${element.tag}> with something in it`);

/** The characters of an emoji as its id writes them: `1f44d`. */
const emojiId = (emoji: string) =>
  Array.from(emoji, (each) => each.codePointAt(0)?.toString(16)).join("-");

/** A macro's parameters, each once, by name. */
const parametersOf = (element: StorageElement) => {
  const found = new Map<string, string>();
  for (const parameter of elementsIn(element)) {
    if (parameter.tag !== "ac:parameter") {
      continue;
    }
    const name = heldBy(parameter, "ac:name")("ac:name") ?? "";
    if (found.has(name)) {
      refuse(`a macro with two of ${name}`);
    }
    found.set(name, textIn(parameter));
  }
  return found;
};

const emoticon = (element: StorageElement) => {
  const held = heldBy(
    element,
    "ac:emoji-fallback",
    "ac:emoji-id",
    "ac:emoji-shortname",
    "ac:name"
  );
  nothingIn(element);
  const fallback = held("ac:emoji-fallback");
  const id = held("ac:emoji-id");
  const says = [
    held("ac:name"),
    held("ac:emoji-shortname"),
    fallback,
    id === emojiId(fallback ?? "") ? undefined : id,
  ].filter((part) => part !== undefined);
  return `[emoji ${[...new Set(says)].join(" ")}]`;
};

const isBody = ({ tag }: StorageElement) =>
  tag === "ac:link-body" || tag === "ac:plain-text-link-body";

/** What it takes to read an element, or `instead` when it is not a known one. */
const orInstead = (reads: () => string, instead: () => string) => {
  try {
    return reads();
  } catch (error) {
    if (error instanceof UnknownError) {
      return instead();
    }
    throw error;
  }
};

/** One text's reading: whom it calls what, and what it has met. */
const reader = (called: (id: string) => string) => {
  const pictures = new Set<StorageElement>();
  const unknown = new Set<StorageElement>();
  /** What each element says: one read as known and then not is not read twice over. */
  const done = new Map<StorageElement, string>();

  /** What a link or a picture points to. */
  const target = (resource: StorageElement): string => {
    const { tag } = resource;
    if (tag === "ri:user") {
      const id = heldBy(resource, "ri:account-id")("ri:account-id");
      nothingIn(resource);
      return `@${called(id ?? refuse("<ri:user> without ri:account-id"))}`;
    }
    if (tag === "ri:page" || tag === "ri:blog-post") {
      const held = heldBy(
        resource,
        "ri:content-title",
        "ri:posting-day",
        "ri:space-key"
      );
      nothingIn(resource);
      return [
        tag === "ri:page" ? "page" : "blog post",
        held("ri:content-title") ?? "itself",
        ...["ri:space-key", "ri:posting-day"].flatMap((name) => {
          const value = held(name);
          return value === undefined ? [] : [`in ${value}`];
        }),
      ].join(" ");
    }
    if (tag === "ri:attachment") {
      const name = heldBy(resource, "ri:filename")("ri:filename");
      const on = elementsIn(resource).map(target);
      return [
        "file",
        name ?? refuse("<ri:attachment> without a name"),
        ...on.map((where) => `on ${where}`),
      ].join(" ");
    }
    if (tag === "ri:space") {
      const key = heldBy(resource, "ri:space-key")("ri:space-key");
      nothingIn(resource);
      return `space ${key ?? refuse("<ri:space> without a key")}`;
    }
    if (tag === "ri:content-entity") {
      const id = heldBy(resource, "ri:content-id")("ri:content-id");
      nothingIn(resource);
      return `content ${id ?? refuse("<ri:content-entity> without an id")}`;
    }
    if (tag === "ri:url") {
      const address = heldBy(resource, "ri:value")("ri:value");
      nothingIn(resource);
      return address ?? refuse("<ri:url> without an address");
    }
    return refuse(`<${tag}>`);
  };

  const link = (element: StorageElement) => {
    const anchor = heldBy(element, "ac:anchor")("ac:anchor");
    const inside = elementsIn(element);
    const bodies = inside.filter(isBody);
    const resources = inside.filter((each) => !isBody(each));
    if (bodies.length > 1 || resources.length > 1) {
      refuse("<ac:link> to more than one thing");
    }
    const words = bodies.map((body) => {
      heldBy(body);
      return body.tag === "ac:link-body"
        ? wordsOf(body.children)
        : textIn(body);
    });
    const [to] = resources;
    const leads = [
      ...(to === undefined ? [] : [target(to)]),
      ...(anchor === undefined ? [] : [`#${anchor}`]),
    ].join(" ");
    if (leads === "") {
      refuse("<ac:link> to nothing");
    }
    return words.length === 0 ? leads : `${words.join("")} (${leads})`;
  };

  const picture = (element: StorageElement) => {
    const held = heldBy(element, "ac:alt", "ac:title");
    const inside = elementsIn(element);
    const captions = inside.filter(({ tag }) => tag === "ac:caption");
    const [shown, ...more] = inside.filter(({ tag }) => tag !== "ac:caption");
    if (
      more.length > 0 ||
      (shown?.tag !== "ri:attachment" && shown?.tag !== "ri:url")
    ) {
      return refuse("<ac:image> of something else than one file or address");
    }
    pictures.add(element);
    const about = [
      held("ac:title"),
      held("ac:alt"),
      ...captions.map((caption) => {
        heldBy(caption);
        return wordsOf(caption.children).trim();
      }),
    ].filter((words) => words !== undefined && words !== "");
    return `[picture: ${[target(shown), ...about].join(", ")}]`;
  };

  const macro = (element: StorageElement) => {
    const name = heldBy(element, "ac:name")("ac:name") ?? "";
    const kind = MACROS.get(name) ?? refuse(`the macro ${name}`);
    const parameters = parametersOf(element);
    for (const [parameter, value] of parameters) {
      if (
        !kind.said.includes(parameter) &&
        kind.looks[parameter]?.test(value) !== true
      ) {
        refuse(`the macro ${name} with ${parameter}`);
      }
    }
    const lacks = kind.needs?.find((each) => !parameters.has(each));
    if (lacks !== undefined) {
      refuse(`the macro ${name} without ${lacks}`);
    }
    const bodies = elementsIn(element).filter(
      ({ tag }) => tag !== "ac:parameter"
    );
    const wanted = {
      none: undefined,
      plain: "ac:plain-text-body",
      rich: "ac:rich-text-body",
    }[kind.body];
    if (
      bodies.length > (wanted === undefined ? 0 : 1) ||
      bodies.some(({ tag }) => tag !== wanted)
    ) {
      refuse(`the macro ${name} with another body`);
    }
    const said = kind.said.flatMap((each) => parameters.get(each) ?? []);
    const inside = bodies.map((body) => {
      heldBy(body);
      return kind.body === "plain" ? textIn(body) : wordsOf(body.children);
    });
    return kind.is === undefined
      ? `\n${[...said, ...inside].join("\n")}\n`
      : `[${[kind.is, ...said].join(" ")}]`;
  };

  const task = (element: StorageElement) => {
    heldBy(element);
    let mark = "[ ]";
    let words = "";
    for (const part of elementsIn(element)) {
      heldBy(part);
      if (part.tag === "ac:task-body") {
        words += wordsOf(part.children);
      } else if (part.tag === "ac:task-status") {
        const status = textIn(part);
        if (status !== "complete" && status !== "incomplete") {
          refuse("a task that is neither complete nor incomplete");
        }
        mark = status === "complete" ? "[x]" : "[ ]";
      } else if (
        (part.tag !== "ac:task-id" && part.tag !== "ac:task-uuid") ||
        !ID.test(textIn(part))
      ) {
        refuse(`a task with <${part.tag}>`);
      }
    }
    return `\n${mark} ${words}`;
  };

  const SPECIAL: ReadonlyMap<string, (element: StorageElement) => string> =
    new Map([
      [
        "a",
        (element) => {
          const href = heldBy(element, "href")("href");
          const words = wordsOf(element.children);
          return `${words} (${href ?? refuse("<a> without href")})`;
        },
      ],
      ["ac:emoticon", emoticon],
      ["ac:image", picture],
      ["ac:link", link],
      ["ac:structured-macro", macro],
      ["ac:task", task],
      [
        "br",
        (element) => {
          heldBy(element);
          return `${nothingIn(element)}\n`;
        },
      ],
      [
        "col",
        (element) => {
          heldBy(element);
          return nothingIn(element);
        },
      ],
      [
        "hr",
        (element) => {
          heldBy(element);
          return `${nothingIn(element)}\n`;
        },
      ],
      [
        "li",
        (element) => {
          heldBy(element);
          return `\n- ${wordsOf(element.children).trim()}`;
        },
      ],
      ...(["td", "th"] as const).map(
        (cell): [string, (element: StorageElement) => string] => [
          cell,
          (element) => {
            heldBy(element);
            return `${wordsOf(element.children).trim()} | `;
          },
        ]
      ),
      [
        "time",
        (element) => {
          const day = heldBy(element, "datetime")("datetime") ?? "";
          nothingIn(element);
          return DATE.test(day) ? day : refuse("a date that is none");
        },
      ],
    ]);

  const known = (element: StorageElement): string => {
    const special = SPECIAL.get(element.tag);
    if (special !== undefined) {
      return special(element);
    }
    if (!BLOCKS.has(element.tag) && !INLINE.has(element.tag)) {
      return refuse(`<${element.tag}>`);
    }
    heldBy(element);
    const words = wordsOf(element.children);
    return BLOCKS.has(element.tag) ? `\n${words}\n` : words;
  };

  /** A part of an element that is not known, as it stands: the parts of a macro say themselves. */
  const part = (node: StorageNode): string => {
    if (!isElement(node)) {
      return says(node);
    }
    if (node.tag === "ac:parameter") {
      const name = node.attributes.get("ac:name") ?? "";
      return ` ${name === "" ? "" : `${name}=`}${node.children.map(part).join("")}`;
    }
    if (PLAIN_BODIES.has(node.tag)) {
      return ` ${node.children.map((child) => (isElement(child) || child.as === "comment" ? says(child) : child.text)).join("")}`;
    }
    if (RICH_BODIES.has(node.tag)) {
      return ` ${wordsOf(node.children)}`;
    }
    return node.tag.startsWith("ri:")
      ? orInstead(
          () => target(node),
          () => says(node)
        )
      : says(node);
  };

  /** What is not known, in brackets: what it is, what stands on it, and everything in it. */
  const asItIs = (element: StorageElement) => {
    const { attributes, children, tag } = element;
    const isMacro = tag === MACRO;
    const name = isMacro ? `macro ${attributes.get("ac:name") ?? ""}` : tag;
    const strange = strangeOn(attributes, isMacro ? ["ac:name"] : []);
    const on = strange.map(([key, value]) => ` ${key}=${value}`).join("");
    const inside = children.map(part).join("");
    return `[${name}${on}${inside === "" ? "" : `:${inside}`}]`;
  };

  const says = (node: StorageNode): string => {
    if (!isElement(node)) {
      return node.as === "text" ? node.text : `[hidden: ${node.text}]`;
    }
    const before = done.get(node);
    if (before !== undefined) {
      return before;
    }
    const words = orInstead(
      () => known(node),
      () => {
        unknown.add(node);
        return asItIs(node);
      }
    );
    done.set(node, words);
    return words;
  };
  const wordsOf = (nodes: readonly StorageNode[]): string =>
    nodes.map(says).join("");

  return (nodes: readonly StorageNode[]): Read => {
    const words = wordsOf(nodes)
      .replaceAll(/[ \t]+\n/gu, "\n")
      .replaceAll(/\n{2,}/gu, "\n")
      .trim();
    return { pictures: pictures.size, unknown, words };
  };
};

/** What a storage-format text says, `called` giving the name of somebody by account id. */
export const storageSays = (
  tree: readonly StorageNode[],
  called: (id: string) => string
): Read => reader(called)(tree);
