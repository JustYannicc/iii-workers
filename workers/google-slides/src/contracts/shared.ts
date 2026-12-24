/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; the two failures of a named object. */
// What every Slides contract shares: the account, ids, failures, and the shape of a page as this
// worker describes it.
import { Id } from "connect/service";
import { Schema } from "effect";
import { closed } from "google-suite/asking";

import { KINDS } from "../google.ts";
import { service } from "../service.ts";

/** A slide, a shape or another object named in a presentation that the worker did not find. */
export class ObjectNotFound extends Schema.TaggedError<ObjectNotFound>()(
  "ObjectNotFound",
  { object_id: Schema.String, presentation_id: Schema.String }
) {
  override get message() {
    return `The presentation has no slide or element ${this.object_id}.`;
  }
}

/** An element inside a group: it is placed relative to the group, so it is moved with the group. */
export class GroupedElement extends Schema.TaggedError<GroupedElement>()(
  "GroupedElement",
  { group_id: Schema.String, object_id: Schema.String }
) {
  override get message() {
    return `${this.object_id} is part of group ${this.group_id}: move or scale the group.`;
  }
}

/** What any Google Slides function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
export const { account } = service;

export const presentationId = Id.annotate({
  description:
    "The presentation's id, as in docs.google.com/presentation/d/<id>/edit.",
});

/** The presentation a change goes into. */
export const editedPresentationId = Id.annotate({
  description:
    "The presentation's id, as in docs.google.com/presentation/d/<id>/edit. One published to the web shows the change there by itself.",
});

/** What a deletion says of the way back. */
export const HISTORY =
  "A person can bring back an earlier version under File > Version history, which no function here can do; Google does not say whether comments on what was removed come back with it.";

/**
 * An object id as Google spells them: letters, digits and underscores, then also dashes and
 * colons. A new slide's first id is often just `p`.
 */
export const ObjectId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9_:-]*$/u)
);

export const objectId = ObjectId.annotate({
  description:
    "A slide's or element's object id, from google-slides::presentations::get or google-slides::presentations::read.",
});

/** An id the caller picks for an object it creates. */
export const newObjectId = Schema.optionalKey(
  ObjectId.check(Schema.isMinLength(5), Schema.isMaxLength(50)).annotate({
    description:
      "The new object's id, 5 to 50 characters, unique in the presentation. Google makes one up when left out.",
  })
);

export const Points = Schema.Finite.annotate({
  description: "In points: 72 to an inch.",
});

export const revisionId = Schema.NullOr(Schema.String).annotate({
  description:
    "The presentation's revision after the change. Pass as required_revision_id to change it only if nobody changed it since.",
});

/** What a change answers. */
export const Changed = Schema.Struct({
  presentation_id: Schema.String,
  revision_id: revisionId,
});

/** What a change that made one object answers. */
export const Created = Schema.Struct({
  ...Changed.fields,
  object_id: Schema.String,
});

/** A cell of a table, for text inside it. */
export const Cell = Schema.optionalKey(
  closed(
    Schema.Struct({
      column: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      row: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    })
  ).annotate({
    description:
      "For a table: the cell, counted from 0. Leave out for a shape or text box.",
  })
);

/** One element of a page, as the worker describes it. */
export const Element = Schema.Struct({
  group_id: Schema.NullOr(Schema.String).annotate({
    description: "The group this element is part of, if any.",
  }),
  height_pt: Schema.NullOr(Schema.Finite),
  kind: Schema.Literals([...KINDS.map(([, kind]) => kind), "other"]),
  object_id: Schema.String,
  placeholder: Schema.NullOr(Schema.String).annotate({
    description:
      "What the layout meant the shape for, such as TITLE or BODY; null for a shape a person added.",
  }),
  shape_type: Schema.NullOr(Schema.String).annotate({
    description: "Such as TEXT_BOX or RECTANGLE.",
  }),
  text: Schema.NullOr(Schema.String).annotate({
    description:
      "The text in it, cut at the elementTextLimit setting (200 characters unless changed); a table's rows one per line, its cells apart by tabs.",
  }),
  text_truncated: Schema.Boolean,
  width_pt: Schema.NullOr(Schema.Finite),
  x_pt: Schema.NullOr(Schema.Finite),
  y_pt: Schema.NullOr(Schema.Finite),
});
export type Element = typeof Element.Type;

/** One page: a slide, or a layout or master. */
export const PageSummary = Schema.Struct({
  elements: Schema.Array(Element),
  layout_id: Schema.NullOr(Schema.String).annotate({
    description: "For a slide: the layout it follows.",
  }),
  notes_object_id: Schema.NullOr(Schema.String).annotate({
    description: "For a slide: the shape holding its speaker notes.",
  }),
  object_id: Schema.String,
  page_type: Schema.String.annotate({
    description: "SLIDE, LAYOUT, MASTER, NOTES or NOTES_MASTER.",
  }),
  skipped: Schema.Boolean.annotate({
    description: "For a slide: whether it is skipped when presenting.",
  }),
});
export type PageSummary = typeof PageSummary.Type;

export const requiredRevisionId = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Change only if the presentation is still at this revision (a revision_id from an earlier answer); Google refuses it otherwise.",
  })
);

export const Index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const pageId = ObjectId.annotate({
  description: "The slide to put it on.",
});

/** Where an element goes on its slide, and how big it is. */
export const placement = {
  height_pt: Schema.optionalKey(Points),
  width_pt: Schema.optionalKey(Points),
  x_pt: Schema.optionalKey(
    Points.annotate({
      description:
        "From the slide's left edge, in points; 0 when only y_pt is given. Without either, Google picks the place.",
    })
  ),
  y_pt: Schema.optionalKey(
    Points.annotate({
      description:
        "From the slide's top edge, in points; 0 when only x_pt is given. Without either, Google picks the place.",
    })
  ),
};

/** A size is both lengths or neither. */
export const wholeSize = Schema.makeFilter(
  (input: { readonly width_pt?: number; readonly height_pt?: number }) =>
    (input.width_pt === undefined) === (input.height_pt === undefined)
      ? true
      : "give both width_pt and height_pt, or neither"
);

export const textRange = {
  end_index: Schema.optionalKey(
    Index.annotate({
      description:
        "Where the range ends, exclusive; the end of the text unless given.",
    })
  ),
  start_index: Schema.optionalKey(
    Index.annotate({
      description:
        "Where the range starts, counted from 0; the start unless given.",
    })
  ),
};

/**
 * Something a person can do in Google Slides that Google's Slides API does not offer. The function
 * stands under the name it will keep, and says which route will do it.
 */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { capability: Schema.String, route: Schema.String }
) {
  override get message() {
    return `Not offered yet: ${this.capability}. Planned route: ${this.route}.`;
  }
}
