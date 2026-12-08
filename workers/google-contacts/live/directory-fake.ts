// The fake of the directory service (google-contacts-directory) for the local proof: the same
// address books as live/fake.ts, answering only what directory.readonly reaches: searching and
// listing the directory, and reading a directory person.
//
//   node packages/google-suite/live/stand-in.ts workers/google-contacts/live/fake.ts \
//     workers/google-contacts/live/directory-fake.ts
import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import { BOOKS, refused } from "./book.ts";
import { answerGroups } from "./groups.ts";
import { answerPeople } from "./people.ts";

const DIRECTORY =
  /^\/v1\/people(?::searchDirectoryPeople|:listDirectoryPeople|\/\d+)$/u;

const fake: Fake = {
  answer: (sent) => {
    const book = BOOKS[sent.account];
    if (book === undefined) {
      return refused(401, "The fake knows no such account.");
    }
    if (!DIRECTORY.test(sent.path)) {
      return refused(403, "Request had insufficient authentication scopes.");
    }
    return (
      answerGroups(book, sent) ??
      answerPeople(book, sent) ??
      refused(404, `The fake has no route for ${sent.method} ${sent.path}.`)
    );
  },
  service: "google-contacts-directory",
};

export default fake;
