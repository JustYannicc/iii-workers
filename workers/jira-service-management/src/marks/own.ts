// What is the person's alone: whether they themselves are mailed about a request, and a file nobody
// sees before a function that asks puts it on one. These run.
import type { DeskMarks } from "./refusing.ts";

export const own: DeskMarks = {
  "api::attach-temporary-file": {
    mark: "nobody_else",
    takes: ["files", "serviceDeskId"],
    why: "On no request, and seen by nobody, until a function that asks puts it there.",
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
