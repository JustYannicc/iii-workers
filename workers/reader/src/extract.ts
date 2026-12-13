// A page's HTML as the article it holds, with what tells whether that is the whole of it:
// how many words came out, and whether the page is a bot check, a consent wall, a sign-in page or
// a paywall.
// Extraction is defuddle's (https://github.com/kepano/defuddle); nothing is fetched here.
import { Defuddle } from "defuddle/node";
import { Effect } from "effect";
import { parseHTML } from "linkedom";

import { orNull } from "./reading.ts";
import { Trouble } from "./trouble.ts";

export interface Extracted {
  readonly title: string | null;
  readonly author: string | null;
  readonly published: string | null;
  readonly site: string | null;
  readonly language: string | null;
  readonly description: string | null;
  readonly markdown: string;
  readonly words: number;
  /** The page is not the content but something in front of it. */
  readonly wall: "bot check" | "consent wall" | "sign-in page" | null;
  /** The publisher marks the article as not free to read. */
  readonly paywalled: boolean;
  /** The page says it is a video or audio. */
  readonly media: boolean;
}

// What sites put in front of the content. These are only looked for on a page with little text:
// an article about captchas, or one with "cookie" in its title, is an article.
// A title that is the wall's own.
const BOT_TITLE =
  /just a moment|attention required|access denied|are you a robot|pardon our interruption|security check|request blocked|verify(?:ing)? (?:that )?you are (?:a )?human/iu;
// Words a challenge page says in its body.
const BOT_BODY =
  /verify(?:ing)? (?:that )?you are (?:a )?human|checking (?:if the site connection is secure|your browser)|enable javascript and cookies to continue|unusual traffic from your/iu;
const CONSENT_TITLE =
  /before you continue|cookie (?:consent|settings|preferences|policy)|your privacy (?:choices|settings)|privacy (?:settings|choices)|zustimmung|einwilligung|datenschutzeinstellungen/iu;
const CONSENT_ADDRESS = /\/(?:consent|zustimmung|gdpr-consent)(?:\/|$)/iu;
// A sign-in page says it is one (its title or its address) and asks for a password (a password
// field, the word, or both title and address): a site's own password box beside a short article,
// or a short article about signing in, is not enough alone.
const SIGN_IN_TITLE =
  /\b(?:sign[ -]?in|log[ -]?in|anmelden|einloggen|se connecter|connexion|iniciar sesi[oó]n|accedi)\b/iu;
const SIGN_IN_ADDRESS =
  /\/(?:log-?in|sign-?in|auth|sso|session\/new|users\/sign_in|accounts?\/login)(?:\/|$)/iu;
const PASSWORD_FIELD = /<input\b[^>]*\btype\s*=\s*["']?password\b/iu;
const PASSWORD_WORD = /\bpassword\b|passwort|mot de passe|contrase[ñn]a/iu;

/** Whether a short page is a sign-in page, by the rule above. */
const signIn = (
  html: string,
  markdown: string,
  title: string | null,
  address: URL | undefined
): boolean => {
  const titled = SIGN_IN_TITLE.test(title ?? "");
  const addressed =
    address !== undefined && SIGN_IN_ADDRESS.test(address.pathname);
  return (
    (titled || addressed) &&
    (PASSWORD_FIELD.test(html) ||
      PASSWORD_WORD.test(markdown) ||
      (titled && addressed))
  );
};

/** The bytes of a page as text, in the character set its headers or its own markup name. */
export const decodeHtml = (bytes: Buffer, contentType: string): string => {
  const named =
    /charset=["']?(?<name>[\w-]+)/iu.exec(contentType)?.groups?.name ??
    /<meta[^>]+charset=["']?(?<name>[\w-]+)/iu.exec(
      bytes.subarray(0, 4096).toString("latin1")
    )?.groups?.name ??
    "utf-8";
  try {
    return new TextDecoder(named).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
};

const countWords = (markdown: string): number => {
  const words = markdown
    .split(/\s+/u)
    .filter((word) => /\p{L}|\p{N}/u.test(word));
  // Chinese, Japanese and Korean are written without spaces: count their characters instead.
  const dense = markdown.match(/[぀-ヿ㐀-鿿가-힯]/gu)?.length ?? 0;
  return Math.max(words.length, Math.round(dense / 2));
};

// linkedom's types lean on TypeScript's DOM library, which a worker does not load: this is the
// part of a document the reader touches itself.
interface Queryable {
  readonly querySelector: (
    selector: string
  ) => { readonly getAttribute: (name: string) => string | null } | null;
}

const isQueryable = (value: unknown): value is Queryable =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "querySelector") === "function";

const parse = (html: string): Queryable => {
  // linkedom hands back a window whose `document` only answers to being read, not to `in`.
  const parsed: unknown = parseHTML(html);
  const document: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "document")
      : undefined;
  if (!isQueryable(document)) {
    throw new Error("the HTML parser gave no document");
  }
  return document;
};

const meta = (document: Queryable, property: string): string =>
  document
    .querySelector(`meta[property="${property}"], meta[name="${property}"]`)
    ?.getAttribute("content")
    ?.trim() ?? "";

// A page with fewer words than this is looked at twice: it may be a wall and not the content.
const WALL_WORDS = 150;

export const extract = (
  html: string,
  url: string
): Effect.Effect<Extracted, Trouble> =>
  Effect.tryPromise({
    catch: (error) =>
      new Trouble({
        message: `The page could not be taken apart: ${error instanceof Error ? error.message : String(error)}`,
        reason: "failed",
      }),
    try: async () => {
      const document = parse(html);
      // Read before defuddle rewrites the document.
      const media =
        meta(document, "og:type").startsWith("video") ||
        meta(document, "og:video") !== "" ||
        meta(document, "og:audio") !== "";
      const siteName = meta(document, "og:site_name");
      const address = URL.canParse(url) ? new URL(url) : undefined;
      // `useAsync: false`: defuddle would otherwise call third-party services by itself.
      const found = await Defuddle(document, url, {
        markdown: true,
        useAsync: false,
      });
      const markdown = found.content.trim();
      const words = countWords(markdown);
      const title = orNull(found.title);
      let wall: Extracted["wall"] = null;
      if (words < WALL_WORDS) {
        if (
          BOT_TITLE.test(title ?? "") ||
          BOT_BODY.test(markdown.slice(0, 800))
        ) {
          wall = "bot check";
        } else if (
          CONSENT_TITLE.test(title ?? "") ||
          (address !== undefined &&
            (address.hostname.startsWith("consent.") ||
              CONSENT_ADDRESS.test(address.pathname)))
        ) {
          wall = "consent wall";
        } else if (signIn(html, markdown, title, address)) {
          wall = "sign-in page";
        }
      }
      return {
        author: orNull(found.author),
        description: orNull(found.description),
        language: orNull(found.language),
        markdown,
        media,
        paywalled: /"isAccessibleForFree"\s*:\s*"?false/iu.test(
          JSON.stringify(found.schemaOrgData ?? null)
        ),
        published: orNull(found.published),
        // The name the site gives itself, else its address: defuddle's own guess can be an author.
        site: orNull(siteName) ?? address?.hostname ?? orNull(found.site),
        title,
        wall,
        words,
      };
    },
  });
