// A search can stop inside any account's page. A Drive token alone would skip the rest of it.
import { createHash } from "node:crypto";

import { Predicate } from "effect";
import type { Fanned } from "google-suite";
import { bytesOf, MOST_BYTES } from "google-suite/answer-size";

import type { searchFiles } from "./contracts.ts";
import type { FileList } from "./drive.ts";
import { refuse } from "./drive.ts";

type Answer = typeof searchFiles.output.Type;
type Page = Answer["next_pages"][number];
type Search = Fanned<typeof FileList.Type>;

const fits = (answer: Answer) => bytesOf(JSON.stringify(answer)) < MOST_BYTES;

/** Read the same page again only if the same files are still in the same order. */
const fingerprint = (
  account: string,
  query: string,
  limit: number,
  page: typeof FileList.Type
) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        account,
        query,
        limit,
        page.files.map(({ id, modifiedTime }) => [id, modifiedTime]),
      ])
    )
    .digest("hex");

export const searchPage = (
  { results, missed }: Search,
  filesByDate: Answer["files"],
  query: string,
  limit: number,
  token: typeof searchFiles.input.Type.page_token
) => {
  const resume = Predicate.isString(token) ? undefined : token;
  const offset = resume?.offset ?? 0;
  const start_page_token = Predicate.isString(token)
    ? token
    : (token?.start_page_token ?? null);
  const pages = results.map(({ account, value }) => ({
    account,
    fingerprint: fingerprint(account, query, limit, value),
    size: value.files.length,
    next: value.nextPageToken,
  }));
  if (
    resume &&
    (resume.fingerprint !== pages[0]?.fingerprint || offset >= pages[0].size)
  ) {
    return refuse(
      409,
      "the search or its page changed. Start the search again"
    );
  }

  // On a continuation only one account was asked. Sorting before skipping keeps the same
  // per-account order as the merged answer, even when Drive answered by relevance.
  const ordered = filesByDate.slice(offset);
  const incomplete = results.some(
    ({ value }) => value.incompleteSearch === true
  );

  const answerAt = (count: number): Answer => {
    const files = ordered.slice(0, count);
    const shown = Map.groupBy(files, (file) => file.account);
    const next_pages: Page[] = [];
    for (const page of pages) {
      const { account, next } = page;
      const position = offset + (shown.get(account)?.length ?? 0);
      if (position < page.size) {
        next_pages.push({
          account,
          left_out: page.size - position,
          page_token: {
            start_page_token,
            fingerprint: page.fingerprint,
            offset: position,
          },
        });
      } else if (next !== undefined && next !== "") {
        next_pages.push({ account, page_token: next });
      }
    }
    return { files, incomplete, missed, next_pages };
  };

  // Count the tokens and missed accounts too. Never repeat an empty part for one account.
  const whole = answerAt(ordered.length);
  if (fits(whole)) {
    return whole;
  }
  let low = pages.length === 1 && ordered.length > 0 ? 1 : 0;
  let high = ordered.length;
  let part = answerAt(low);
  if (!fits(part)) {
    // The token already points past this file. Keep its identity so it can still be opened.
    const [file] = part.files;
    if (file) {
      const short = {
        ...part,
        files: [],
        oversized_file: { account: file.account, id: file.id },
      };
      if (fits(short)) {
        return short;
      }
    }
    return refuse(
      413,
      "the accounts or page tokens cannot fit in one answer. Try one account or a narrower search"
    );
  }
  while (high - low > 1) {
    const middle = Math.floor((high + low) / 2);
    const candidate = answerAt(middle);
    if (fits(candidate)) {
      low = middle;
      part = candidate;
    } else {
      high = middle;
    }
  }
  return part;
};
