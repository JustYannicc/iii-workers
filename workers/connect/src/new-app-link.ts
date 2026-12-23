// A service's page for a new OAuth app, opened with its form filled in: a description says the page
// and what it takes (`connecting.app_from.new_app`), and connect puts in what only it knows, the
// address it signs in through and the scopes a sign-in asks for. So the app always fits the sign-in,
// and the person types neither.
import { Schema } from "effect";

import type { NewAppLink } from "./contracts.ts";

/** What connect fills in. */
export interface AppFacts {
  readonly redirectUri: string;
  readonly scopes: readonly string[];
  /** What joins the scopes in a string. */
  readonly separator: string;
}

const PLACEHOLDER = /\{(?<name>[a-z_]+)\}/gu;
const KNOWN: ReadonlySet<string> = new Set(["redirect_uri", "scopes"]);
const SCOPES = "{scopes}";
/** Longer than any form's own fields need, and still an address every browser and server takes. */
const MOST_QUERY = 4000;

const isText = Schema.is(Schema.String);
const isList = Schema.is(Schema.Array(Schema.Json));
const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json));

const filledText = (text: string, facts: AppFacts) =>
  text.replaceAll(PLACEHOLDER, (whole, name: string) => {
    if (name === "redirect_uri") {
      return facts.redirectUri;
    }
    return name === "scopes" ? facts.scopes.join(facts.separator) : whole;
  });

const filledJson = (value: Schema.Json, facts: AppFacts): Schema.Json => {
  if (isText(value)) {
    return value === SCOPES ? facts.scopes : filledText(value, facts);
  }
  if (isList(value)) {
    return value.map((each) => filledJson(each, facts));
  }
  return isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, each]) => [
          key,
          filledJson(each, facts),
        ])
      )
    : value;
};

/** The finished address. */
export const newAppUrl = (
  { query, url }: typeof NewAppLink.Type,
  facts: AppFacts
): string => {
  const page = new URL(url);
  for (const [name, value] of Object.entries(query)) {
    page.searchParams.set(
      name,
      isText(value)
        ? filledText(value, facts)
        : JSON.stringify(filledJson(value, facts))
    );
  }
  return page.href;
};

/** What is wrong with one, if anything; its page is judged where every page is. */
export const newAppProblem = ({
  query,
  url,
}: typeof NewAppLink.Type): "address" | "placeholder" | "long" | undefined => {
  if (/[?#]/u.test(url)) {
    return "address";
  }
  const said = JSON.stringify(query);
  if (said.length > MOST_QUERY) {
    return "long";
  }
  return [...said.matchAll(PLACEHOLDER)].some(
    ([, name = ""]) => !KNOWN.has(name)
  )
    ? "placeholder"
    : undefined;
};
