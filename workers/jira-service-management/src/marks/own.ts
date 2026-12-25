// What is the person's alone: whether they themselves are mailed about a request, and a file that
// is on no request and that nobody sees. These run.
import type { DeskMarks } from "./refusing.ts";

export const own: DeskMarks = {
  "api::attach-temporary-file": {
    mark: "nobody_else",
    takes: ["files", "serviceDeskId"],
    why: "That alone puts it on no request and shows it to nobody.",
  },
  "api::subscribe": {
    mark: "nobody_else",
    takes: ["issueIdOrKey"],
    why: "Only the person's own mails about one request.",
  },
  "api::unsubscribe": {
    mark: "nobody_else",
    takes: ["issueIdOrKey"],
    why: "Only the person's own mails about one request.",
  },
};
