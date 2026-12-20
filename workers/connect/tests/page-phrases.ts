// Every phrase connect can say, read from its tables in src/phrases/, and what the page says for
// each: what tests of the page's words walk.
import { readdirSync } from "node:fs";

import { Schema } from "effect";

import { SignInFailed } from "../src/contracts.ts";
import type { Saying } from "../src/said-spec.ts";
import { wordsFor } from "../ui/src/failure-words.ts";

/** A phrase module as it is: each export a table of phrase ids and their texts. */
const decodeTables = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.String))
);

/** Every phrase id of every table in src/phrases/. */
export const phraseIds = async (): Promise<readonly string[]> => {
  const folder = new URL("../src/phrases/", import.meta.url);
  const tables = await Promise.all(
    readdirSync(folder)
      .filter((file) => file.endsWith(".ts"))
      .map(async (file): Promise<readonly string[]> => {
        const loaded = decodeTables(await import(new URL(file, folder).href));
        return Object.values(loaded).flatMap((table) => Object.keys(table));
      })
  );
  return tables.flat().toSorted();
};

/** The table a phrase id belongs to: what comes before its first dot. */
export const tableOf = (id: string) => id.slice(0, id.indexOf("."));

/** What the page says for a failure carrying this phrase, on a row named Cloudflare DNS. */
export const pageWords = (id: string, args: Saying["args"] = {}) =>
  wordsFor(
    new SignInFailed({ kind: "key", reason: "-", said: { args, id } }),
    "Cloudflare DNS"
  );
