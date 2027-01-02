// Every function the worker serves, in one layer the worker and the tests share.
import { Layer } from "effect";
import { serve } from "iii-effect";

import * as api from "./api.ts";
import * as branchProtection from "./branch-protection.ts";
import * as ciChanges from "./ci-changes.ts";
import * as ci from "./ci.ts";
import * as comments from "./comments.ts";
import * as deleting from "./deleting.ts";
import * as describing from "./describing.ts";
import * as features from "./features.ts";
import * as fileDownload from "./file-download.ts";
import * as files from "./files.ts";
import * as inbox from "./inbox.ts";
import * as issueChanges from "./issue-changes.ts";
import { issueWatching } from "./issue-watch.ts";
import * as issues from "./issues.ts";
import * as items from "./items/functions.ts";
import * as lettingIn from "./letting-in.ts";
import { findLinkedItemsLive, readLinkedItemsLive } from "./linked.ts";
import * as members from "./members.ts";
import * as merging from "./merging.ts";
import * as moving from "./moving.ts";
import * as mrChanges from "./mr-changes.ts";
import * as mrReview from "./mr-review.ts";
import { mrWatching } from "./mr-watch.ts";
import * as mrWork from "./mr-work.ts";
import * as mrs from "./mrs.ts";
import { pipelineWatching } from "./pipeline-watch.ts";
import * as planned from "./planned.ts";
import * as projects from "./projects.ts";
import * as relay from "./relay.ts";
import * as repoChanges from "./repo-changes.ts";
import * as repos from "./repos.ts";
import * as search from "./search.ts";
import * as variableChanges from "./variable-changes.ts";

// What a click on a page runs of these (`acts`, items/change.ts) is no function of its own.
const { acts: _ofComments, ...commentFunctions } = comments;
const { acts: _ofIssues, ...issueFunctions } = issueChanges;
const { acts: _ofMrs, ...mrFunctions } = mrChanges;
const { acts: _ofPipelines, ...ciFunctions } = ciChanges;
const { acts: _ofReviews, ...reviewFunctions } = mrReview;
const { acts: _ofWork, ...workFunctions } = mrWork;

export const functions = serve(
  ...Object.values(relay),
  ...Object.values(repos),
  ...Object.values(mrs),
  ...Object.values(issues),
  ...Object.values(items),
  findLinkedItemsLive,
  readLinkedItemsLive,
  ...Object.values(ci),
  ...Object.values(search),
  ...Object.values(files),
  ...Object.values(fileDownload),
  ...Object.values(inbox),
  ...Object.values(planned),
  ...Object.values(api),
  ...Object.values(issueFunctions),
  ...Object.values(mrFunctions),
  ...Object.values(reviewFunctions),
  ...Object.values(workFunctions),
  ...Object.values(commentFunctions),
  ...Object.values(ciFunctions),
  ...Object.values(repoChanges),
  ...Object.values(variableChanges),
  ...Object.values(members),
  ...Object.values(lettingIn),
  ...Object.values(branchProtection),
  ...Object.values(projects),
  ...Object.values(deleting),
  ...Object.values(moving),
  ...Object.values(merging),
  ...Object.values(features),
  ...Object.values(describing)
);

/** One chat follows one merge request, issue or pipeline: the functions, and the clock behind them. */
export const watches = Layer.mergeAll(
  mrWatching.layer,
  issueWatching.layer,
  pipelineWatching.layer
);
