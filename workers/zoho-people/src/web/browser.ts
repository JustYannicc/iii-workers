// The functions of iii's browser worker this worker calls, as contracts. Only the fields used here
// are declared; the browser worker's own page has the rest.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const Id = Schema.Struct({ session_id: Schema.String });

export const startSession = defineFunction({
  description: "Open a tab in the browser worker's shared profile.",
  id: "browser::sessions::start",
  input: Schema.Struct({ ttl_ms: Schema.Int, url: Schema.String }),
  output: Schema.Struct({
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    session_id: Schema.String,
    url: Schema.String,
  }),
});

export const stopSession = defineFunction({
  description: "Close a tab for good.",
  id: "browser::sessions::stop",
  input: Id,
  output: Schema.Unknown,
});

export const navigate = defineFunction({
  description: "Go to an address and wait for it to load.",
  id: "browser::navigate",
  input: Schema.Struct({
    session_id: Schema.String,
    timeout_ms: Schema.Int,
    url: Schema.String,
  }),
  output: Schema.Struct({
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    ok: Schema.Boolean,
    title: Schema.optionalKey(Schema.NullOr(Schema.String)),
    url: Schema.String,
  }),
});

export const Element = Schema.Struct({
  label: Schema.String,
  ref: Schema.String,
  role: Schema.String,
});

export const elements = defineFunction({
  description: "The page's visible controls and text.",
  id: "browser::elements",
  input: Id,
  output: Schema.Struct({
    busy: Schema.optionalKey(Schema.Boolean),
    elements: Schema.Array(Element),
    text: Schema.String,
    title: Schema.String,
    url: Schema.String,
  }),
});

export const act = defineFunction({
  description: "Click a control by its ref.",
  id: "browser::act",
  input: Schema.Struct({
    action: Schema.Literal("click"),
    ref: Schema.String,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    detail: Schema.optionalKey(Schema.String),
    ok: Schema.Boolean,
  }),
});

export const handoff = defineFunction({
  description:
    "Pause a tab until a person has done something only they can do.",
  id: "browser::handoff",
  input: Schema.Struct({
    // What the button says. A browser worker that does not know it ignores it.
    confirm_label: Schema.String,
    instructions: Schema.String,
    session_id: Schema.String,
    timeout_ms: Schema.Int,
  }),
  output: Schema.Struct({
    confirmed: Schema.Boolean,
    url: Schema.String,
    via: Schema.String,
  }),
});
