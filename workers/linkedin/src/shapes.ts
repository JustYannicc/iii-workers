/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The parts of a LinkedIn profile the functions take and return.
import { Schema } from "effect";

export const EntryId = Schema.String.check(
  Schema.isPattern(/^\d{1,30}$/u)
).annotate({
  description:
    "LinkedIn's id of the entry, as linkedin::profile::get returns it",
});

const Month = Schema.Int.check(Schema.isBetween({ maximum: 12, minimum: 1 }));
const Year = Schema.Int.check(
  Schema.isBetween({ maximum: 2100, minimum: 1900 })
);

/** A month of a year, as LinkedIn's date pickers take it. */
export const YearMonth = Schema.Struct({ month: Month, year: Year });
export type YearMonth = typeof YearMonth.Type;

/** A year, and a month where LinkedIn's education form is given one. */
export const YearMaybeMonth = Schema.Struct({
  month: Schema.optionalKey(Month),
  year: Year,
});
export type YearMaybeMonth = typeof YearMaybeMonth.Type;

export const EmploymentType = Schema.Literals([
  "full_time",
  "part_time",
  "self_employed",
  "freelance",
  "contract",
  "internship",
  "apprenticeship",
  "seasonal",
]);
export type EmploymentType = typeof EmploymentType.Type;

export const Visibility = Schema.Literals([
  "recruiters_only",
  "all_members",
]).annotate({
  description:
    "Who sees Open to work: recruiters_only, or all_members (the green frame everyone sees)",
});
export type Visibility = typeof Visibility.Type;

export const ShareWithNetwork = Schema.Boolean.annotate({
  description:
    "Whether LinkedIn tells the person's network about the new entry: false unless the person asks for it. The form's switch is set to it and read live right before Save, and the save goes on only if it stands so",
});

/** Who sees a change to the profile's own fields, where LinkedIn's form does not say. */
export const PROFILE_AUDIENCE = "everyone who can see the LinkedIn profile";

export const ProfileAudience = Schema.Literal(PROFILE_AUDIENCE).annotate({
  description: `Who sees the change once saved, as the person approves it. LinkedIn's form for it does not say, and LinkedIn shows the profile's fields to whoever can see the profile, so this is the only value: "${PROFILE_AUDIENCE}"`,
});

export const LocationType = Schema.Literals(["on_site", "hybrid", "remote"]);
export type LocationType = typeof LocationType.Type;

const Text = Schema.NonEmptyString;

const End = Schema.Union([YearMonth, Schema.Literal("present")]).annotate({
  description:
    "When the role ended, or present for a role the person still holds",
});
export type End = typeof End.Type;

/** What an experience entry holds; on an edit, every field but the id is optional. */
export const experienceFields = {
  company: Text.annotate({
    description: "The company, as the person names it",
  }),
  description: Text,
  employment_type: EmploymentType,
  end: End,
  location: Text.annotate({
    description: "A place; LinkedIn's first suggestion for it is taken",
  }),
  location_type: LocationType,
  start: YearMonth,
  title: Text,
};

export const educationFields = {
  activities: Text,
  degree: Text,
  description: Text,
  end: YearMaybeMonth.annotate({
    description: "When it ended, or is expected to",
  }),
  field_of_study: Text,
  grade: Text,
  school: Text.annotate({
    description: "The school; LinkedIn's first suggestion for it is taken",
  }),
  start: YearMaybeMonth,
};

export const Section = Schema.Literals([
  "experience",
  "education",
  "skills",
  "featured",
]);
export type Section = typeof Section.Type;

const Shown = Schema.NullOr(Schema.String);
const Id = Schema.NullOr(Schema.String).annotate({
  description:
    "LinkedIn's id of the entry, for editing or removing it; null when its edit link was not found",
});

export const Profile = Schema.Struct({
  not_read: Schema.Array(
    Schema.Union([
      Section,
      Schema.Literals(["about", "headline", "open_to_work"]),
    ])
  ).annotate({
    description:
      "What could not be read off LinkedIn's page, and is left out of this answer: it says nothing of whether the person has any. Empty when everything asked for was read.",
  }),
  possibly_more: Schema.Array(Section).annotate({
    description:
      "Lists read from a single page. LinkedIn may load more entries on scroll.",
  }),
  about: Schema.optionalKey(Shown),
  account: Schema.String,
  education: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ dates: Shown, degree: Shown, id: Id, school: Shown })
    )
  ),
  experience: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        company: Shown.annotate({
          description:
            "Null when LinkedIn says it once above several roles of the same company",
        }),
        dates: Shown,
        id: Id,
        title: Shown,
      })
    )
  ),
  featured: Schema.optionalKey(
    Schema.Array(Schema.Struct({ detail: Shown, id: Id, title: Shown }))
  ),
  headline: Schema.optionalKey(Shown),
  name: Shown,
  open_to_work: Schema.optionalKey(
    Schema.Struct({
      details: Shown.annotate({
        description:
          "What the profile's Open to work card says, including who can see it",
      }),
      open: Schema.Boolean,
      titles: Shown,
    })
  ),
  profile: Schema.String.annotate({
    description: "The profile's public name, as in linkedin.com/in/<profile>",
  }),
  skills: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Id, name: Shown }))
  ),
});
export type Profile = typeof Profile.Type;

/** What a change did, or does once the person approves it, in words. */
export const Changed = Schema.Struct({
  account: Schema.String,
  change: Schema.String.annotate({
    description:
      "The change in words, the same in both calls: what the person approves, and the sentence web-sessions is given as the write",
  }),
  shown: Schema.optionalKey(
    Schema.Record(Schema.String, Shown).annotate({
      description:
        "With status preview: what LinkedIn's form shows right before Save, filled in as asked. The save reads the form again there and goes on only if it shows exactly this",
    })
  ),
  status: Schema.Literals(["preview", "saved"]).annotate({
    description:
      "preview: nothing was saved; show the person `change` and `shown`, and once they approve call the change itself with the same input. saved: LinkedIn saved the change, on the person's allow of exactly that call",
  }),
});

export const FeaturedItem = Schema.Union([
  Schema.Struct({
    description: Schema.optionalKey(Text),
    kind: Schema.Literal("link"),
    title: Schema.optionalKey(
      Text.annotate({
        description: "Replaces the title LinkedIn takes from the page",
      })
    ),
    url: Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/u)),
  }),
  Schema.Struct({
    kind: Schema.Literal("post"),
    post: Schema.String.check(
      Schema.isPattern(/^urn:li:(?:activity|share|ugcPost):\d{1,30}$/u)
    ).annotate({
      description: "One of the person's own posts, as urn:li:activity:<id>",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("media"),
    name: Text.annotate({ description: "The file's name" }),
  }).annotate({
    description:
      "An uploaded image or document; refused: web-sessions has no step that uploads a file",
  }),
]);
export type FeaturedItem = typeof FeaturedItem.Type;
