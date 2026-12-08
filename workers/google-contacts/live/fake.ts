// A fake of the People API for the local proof (packages/google-suite/live/stand-in.ts): made-up
// people and groups per account, in memory, answered in the shapes Google documents
// (https://developers.google.com/people/api/rest). Like Google, a search before the account's
// warm-up answers nothing, and a change with an old etag is refused.
import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import { BOOKS, refused } from "./book.ts";
import { answerGroups } from "./groups.ts";
import { answerPeople } from "./people.ts";

/** What only directory.readonly reaches; live/directory-fake.ts answers it. */
const DIRECTORY =
  /^\/v1\/people(?::searchDirectoryPeople|:listDirectoryPeople|\/\d+)$/u;

const fake: Fake = {
  answer: (sent) => {
    const book = BOOKS[sent.account];
    if (book === undefined) {
      return refused(401, "The fake knows no such account.");
    }
    if (DIRECTORY.test(sent.path)) {
      return refused(403, "Request had insufficient authentication scopes.");
    }
    return (
      answerPeople(book, sent) ??
      answerGroups(book, sent) ??
      refused(404, `The fake has no route for ${sent.method} ${sent.path}.`)
    );
  },
  service: "google-contacts",
};

export default fake;
