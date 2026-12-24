// The functions written by hand that ask, by their ids without the worker's name.
import * as asked from "./contracts/asked.ts";
import * as marks from "./marks/by-hand.ts";

export const BY_HAND = {
  "comments::create": {
    asked: asked.createCommentAsked,
    mark: marks.createCommentMark,
  },
  "comments::delete": {
    asked: asked.deleteCommentAsked,
    mark: marks.deleteCommentMark,
  },
  "comments::update": {
    asked: asked.updateCommentAsked,
    mark: marks.updateCommentMark,
  },
  "issues::create": {
    asked: asked.createIssueAsked,
    mark: marks.createIssueMark,
  },
  "issues::delete": {
    asked: asked.deleteIssueAsked,
    mark: marks.deleteIssueMark,
  },
  "issues::transition": {
    asked: asked.transitionIssueAsked,
    mark: marks.transitionIssueMark,
  },
  "issues::update": {
    asked: asked.updateIssueAsked,
    mark: marks.updateIssueMark,
  },
  "worklogs::add": { asked: asked.addWorklogAsked, mark: marks.addWorklogMark },
} as const;
