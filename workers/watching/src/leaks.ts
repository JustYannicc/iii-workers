// A scan for what would mean a service's internals leaked into what a person or an agent reads,
// for a service behind the layer whose only route is its own web pages: an address, a host other
// than the service's own public site, a path (on that site too), a credential's name, or a bare
// identifier the service and the layer do not publish themselves (a field, a key, a header, a
// type, as code writes them). The texts come from everywhere a service writes them: its
// contracts' descriptions and schema annotations, the strings its sources hold (its refusals
// among them), its README, skill, manifest and permissions, and the strings its tests send.
//
//   import { contractTexts, isContract, layerNames, scanForLeaks } from "watching/testing";
//   const { names, texts } = contractTexts(Object.values(contracts).filter(isContract));
//   scanForLeaks(texts, "example.tv", new Set([...names, ...layerNames()]));
import type { Schema } from "effect";

import { contractTexts, isContract, schemaTexts } from "./contract-text.ts";
import type { Contract } from "./contract-text.ts";
import * as layer from "./contracts.ts";
import { providerContracts } from "./provider.ts";
import {
  fileText,
  filesUnder,
  sourceStrings,
  yamlText,
} from "./source-text.ts";
import type { Text } from "./source-text.ts";

export {
  comments,
  fileText,
  keys,
  literals,
  patterns,
  sourceStrings,
  yamlText,
} from "./source-text.ts";
export type { Text } from "./source-text.ts";
export { contractTexts, isContract, schemaTexts } from "./contract-text.ts";
export type { Contract } from "./contract-text.ts";

/** Something a reader would see that names how the service is reached, and where. */
export interface Finding {
  readonly what: string;
  readonly where: string;
}

const ADDRESS = /https?:\/\/\S*/giu;
/** Any word ending in a top-level domain, other than a repository file's own extension. */
const HOST =
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?!(?:ts|js|mjs|json|ya?ml|md|html)\b)[a-z]{2,}\b(?!\.(?:ts|js|mjs|json|ya?ml|md|html)\b)/giu;
/**
 * The top-level domains a host in a comment ends in, in any case: common ones, the ones a video
 * service's hosts use, and the ones a private network's do, that are not also code words.
 */
const COMMON_DOMAIN =
  /^[a-z0-9.-]*\.(?:com|net|org|io|app|tv|dev|co|ai|gg|sh|fm|ly|cloud|ch|de|uk|us|eu|fr|nl|jp|ca|au|xyz|video|media|stream|live|network|site|online|tech|internal|local|lan|corp|home)$/iu;
/**
 * A path: a slash starting a word, then a segment that starts with a letter, and any more. A host
 * followed by a path is the host's to catch, the service's own site included.
 */
const PATH =
  /(?<=^|[\s`'"(=])\/[A-Za-z_](?:[\w.-]*[\w-])?(?:\/[\w.:<>-]*[\w<>])*\/?(?![\w/])/gu;
/**
 * A credential's name in any case, on its own or at the end of a code name, written apart or run
 * together: bearer, authorization, cookie, token, header, session id, API key, JWT, CSRF (authCookie,
 * visit_token, csrftoken, sessionid, apikey).
 */
const CREDENTIAL =
  /(?:bearer|authorization|cookies?|tokens?|headers?|(?:sess(?:ion)?[\s_-]?id|api[\s_-]?key|jwt|[cx]srf)s?)(?![a-z0-9])/giu;
/**
 * An identifier as code writes it: snake_case, SCREAMING_SNAKE, camelCase, a capitalised name
 * with two or more capitals and a lower-case letter (FeedItems, VHXSession, NebulaJWT), a header (Capitalised-Kebab with acronyms, or lower-case x-…), an all-caps word of
 * six or more letters (a cookie's name; not README and the like, nor a host's first word), or
 * one that starts with an underscore.
 */
const IDENTIFIER =
  /(?<![\w-])(?:_+[A-Za-z][\w-]*|[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+|(?=[A-Za-z0-9]*[a-z])[A-Z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*|[A-Z][A-Za-z0-9]*(?:-[A-Z][A-Za-z0-9]*)+|x-[a-z0-9]+(?:-[a-z0-9]+)*|(?!(?:README|LICENSE|CHANGELOG)\b)[A-Z][A-Z0-9]{5,}(?!\.\w))(?![\w-])/gu;

/**
 * What a comment may name that is a cookie's or a session's name, though comments name code:
 * one that starts with an underscore, an all-caps word of six or more letters, or a code name with
 * a session's or a login's word in it (vhx_session, nebulaAuth, remember-me).
 */
const COOKIE_NAME =
  /(?<![\w-])(?:_+[A-Za-z][\w-]*|(?!(?:README|LICENSE|CHANGELOG)\b)[A-Z][A-Z0-9]{5,}(?!\.\w)|(?=[A-Za-z][\w-]*(?:[_-][A-Za-z0-9]|[a-z0-9][A-Z]))(?=[\w-]*(?:[Ss]ess|[Aa]uth|[Ss]id|[Ll]ogin|[Rr]emember|[Ll]ogged))[A-Za-z][\w-]*)(?![\w-])/gu;

/**
 * A request header's name, as an object's key written without quotes: the ones a site's own pages
 * send that are not a credential's word.
 */
const HEADER_KEY =
  /^(?:referr?er|origin|accept|host|user_?agent|forwarded|via|dnt|pragma|etag|set_?cookie)$/giu;

/** Link targets to this repository's own pages, which a reader follows rather than reads. */
const OWN_LINKS =
  /\]\(https:\/\/github\.com\/JustYannicc\/iii-workers\/[^)]*\)/gu;
/** This repository's own address on its own, as a manifest's `repo` gives it. */
const OWN_ADDRESS =
  /(?<![\w/])https:\/\/github\.com\/JustYannicc\/iii-workers(?=\s|$)/gmu;

const matches = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map(({ 0: what, index }) => ({ index, what }));

/**
 * Every leak in `texts`. `site` is the service's own public website, the one host a reader may
 * see named, and only on its own; `known` are the identifiers the service and the layer publish,
 * and the product names its prose uses (YouTube, CollegeHumor), which read like code.
 */
export const scanForLeaks = (
  texts: readonly Text[],
  site: string,
  known: ReadonlySet<string>
): Finding[] =>
  texts.flatMap(({ comment, key, text, where }) => {
    if (key === true) {
      // A key is code's or iii's name: read for a credential's, a request header's or a cookie's.
      return [
        ...matches(text, CREDENTIAL),
        ...matches(text, HEADER_KEY),
        ...matches(text, COOKIE_NAME).filter(({ what }) => !known.has(what)),
      ].map(({ what }) => ({ what, where }));
    }
    const readable = text
      .replaceAll(OWN_LINKS, "]")
      .replaceAll(OWN_ADDRESS, " ");
    // The site on its own: nothing after it but the end, a space or a sentence's punctuation. In
    // a comment, a dotted name of code (Effect.gen, process.env) is not a host: there a host is
    // one that ends in a domain people register.
    const hosts = matches(readable, HOST).filter(
      ({ index, what }) =>
        (comment !== true || COMMON_DOMAIN.test(what)) &&
        (what.toLowerCase() !== site ||
          !/^(?:$|[\s)\]"'`,;]|[.:!?](?:\s|$))/u.test(
            readable.slice(index + what.length)
          ))
    );
    return [
      ...matches(readable, ADDRESS),
      ...hosts,
      ...matches(readable, PATH),
      ...matches(readable, CREDENTIAL),
      ...(comment === true
        ? matches(readable, COOKIE_NAME)
        : matches(readable, IDENTIFIER)
      ).filter(({ what }) => !known.has(what)),
    ].map(({ what }) => ({ what, where }));
  });

/** The identifiers written in `texts`: what a module publishes in its own descriptions. */
export const identifiersIn = (texts: readonly Text[]): Set<string> =>
  new Set(
    texts.flatMap(({ text }) =>
      matches(text, IDENTIFIER).map(({ what }) => what)
    )
  );

/**
 * What the watching layer publishes: its contracts' fields, literals and type names, and the
 * identifiers its descriptions write.
 */
export const layerNames = (): Set<string> => {
  // The layer's own functions, and the releases a service behind it answers: `skipped`, which a
  // backend answers because the contract asks for it, is the layer's name.
  const own = contractTexts([
    ...Object.values(layer).filter(isContract),
    providerContracts("layer").releases,
  ]);
  return new Set([
    ...own.names,
    ...own.definitions,
    ...identifiersIn(own.texts),
  ]);
};

/** The repository's own names a service's prose may use. */
const REPOSITORY_NAMES = [
  // The switch that keeps a person's content out of traces.
  "III_DISABLE_TRACE_PAYLOADS",
  // A contract's mark for what spends money or sends in the person's name, and approval-gate's
  // list of functions that always wait for a person.
  "onBehalf",
  "always_ask",
  // The worker that runs a site's own pages as an account: the route a refusal names.
  "web-sessions",
  // The agent harness's session on a call's metadata, which a test of approval sends.
  "__harness_session",
];

interface Settings {
  readonly description: string;
  readonly schema: Schema.Top;
}

/**
 * Everything a service behind the layer writes for a reader, gathered from its folder: its
 * contracts' schemas, its settings, every file under src/ and tests/ (except `skip`, such as the
 * scan's own test), its manifest's description, README and skill. With it, the names it may write
 * (its own, the layer's, the repository's, and `products` its prose names), the names it publishes
 * beyond the layer's, every file under src/ and tests/, and the ones read.
 */
export const serviceTexts = (service: {
  /** Its contracts: every one its module exports (`Object.values(contracts).filter(isContract)`). */
  readonly contracts: readonly Contract[];
  readonly products?: readonly string[];
  /** Names another package publishes and the service's contracts carry, such as person-approval's. */
  readonly shared?: ReadonlySet<string>;
  readonly root: URL;
  readonly settings?: Settings;
  readonly skip?: readonly string[];
}) => {
  const skip = service.skip ?? [];
  const own = contractTexts(service.contracts);
  const configured =
    service.settings === undefined
      ? { names: new Set<string>(), texts: [] }
      : schemaTexts(service.settings.schema);
  const layered = layerNames();
  const shared = service.shared ?? new Set<string>();
  const published = [...new Set([...own.names, ...configured.names])]
    .filter((name) => !layered.has(name) && !shared.has(name))
    .toSorted();
  const settingsTexts: Text[] =
    service.settings === undefined
      ? []
      : [
          { text: service.settings.description, where: "settings" },
          ...configured.texts.map((text) => ({ text, where: "settings" })),
        ];
  const folders = ["src", "tests"] as const;
  const files = folders.flatMap((folder) =>
    filesUnder(new URL(`${folder}/`, service.root)).map(
      (name) => `${folder}/${name}`
    )
  );
  const texts: Text[] = [
    ...own.texts,
    ...settingsTexts,
    ...folders.flatMap((folder) =>
      sourceStrings(new URL(`${folder}/`, service.root), folder, skip)
    ),
    fileText(new URL("README.md", service.root), "README.md"),
    fileText(new URL("skills/SKILL.md", service.root), "skills/SKILL.md"),
    ...yamlText(new URL("iii.worker.yaml", service.root), "iii.worker.yaml"),
    ...yamlText(
      new URL("iii-permissions.yaml", service.root),
      "iii-permissions.yaml"
    ),
  ];
  const known = new Set([
    ...own.names,
    ...configured.names,
    ...layered,
    ...shared,
    ...REPOSITORY_NAMES,
    ...(service.products ?? []),
  ]);
  const read = [...new Set(texts.map(({ where }) => where))].filter((where) =>
    files.includes(where)
  );
  return { files, known, published, read, texts };
};
