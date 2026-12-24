// A comment as Jira has it now, for the names a call about it carries.
import type { Given } from "atlassian";
import { Schema } from "effect";

import { service } from "../service.ts";
import { API } from "../site.ts";
import { Visibility } from "../visibility.ts";
import { idAt, issueOf, Whose } from "./reads.ts";
import type { Site } from "./reads.ts";

export const readComment = (given: Given, at: Site) =>
  at
    .send({
      method: "GET",
      params: {
        comment: idAt(given, "id"),
        issue: issueOf(given),
      },
      path: `${API}/issue/{issue}/comment/{comment}`,
    })
    .pipe(
      service.as(
        Schema.Struct({
          author: Whose,
          body: Schema.optionalKey(Schema.Json),
          jsdPublic: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
          visibility: Visibility,
        })
      )
    );
