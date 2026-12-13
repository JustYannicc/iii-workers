import { contents } from "@ui-sdk/effect/primitive";
import { Select } from "@ui-sdk/effect/select";
import { Switch } from "@ui-sdk/effect/switch";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";

export const Frequency = Schema.Literals(["daily", "weekly", "monthly"]);

const frequencies: { value: typeof Frequency.Type; label: string }[] = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
];

// The page's state is two atoms. Anything holding the same AtomRegistry reads and writes them:
// the components below, another page, or a test.
export const digestAtom = Atom.make(false).pipe(Atom.keepAlive);
export const frequencyAtom = Atom.make<typeof Frequency.Type>("weekly").pipe(
  Atom.keepAlive
);

const Digest = UiAtom.share(digestAtom, {
  name: "Digest",
  schema: Schema.Boolean,
});
const Often = UiAtom.share(frequencyAtom, {
  name: "Frequency",
  schema: Frequency,
});

const Message = UiSchema.TaggedEnum({
  DigestChanged: { on: Schema.Boolean },
  FrequencyChanged: { frequency: Frequency },
});

export const summary = (
  on: boolean,
  frequency: typeof Frequency.Type
): string => (on ? `A ${frequency} digest is on.` : "No digest.");

/** Notification settings: ui-sdk's Switch and Select, controlled by the two atoms. */
export const Settings = Html.component({
  name: "Settings",
  model: Schema.Null,
  message: Message,
  reads: { digest: Digest, frequency: Often },
}).make({
  init: () => null,
  update: ($, message) =>
    Message.match(message, {
      DigestChanged: ({ on }) => $.run(Digest.set(on)),
      FrequencyChanged: ({ frequency }) => $.run(Often.set(frequency)),
    }),
  view: (h) =>
    h.section.children(
      h.h1("Notifications"),
      Switch(h, {
        props: { checked: h.reads.digest },
        onEmit: {
          CheckedChange: ({ args: [on] }) => Message.DigestChanged({ on }),
        },
        view: (control) =>
          h.label.children(
            "Email digest",
            control.root(h.button).children(control.thumb(h.span)),
            control.input(h.input)
          ),
      }),
      Select(h, {
        props: {
          value: h.reads.frequency,
          items: frequencies,
          disabled: !h.reads.digest,
        },
        onEmit: (event) => {
          const value: unknown =
            event._tag === "ValueChange" ? event.args[0] : null;
          return Schema.is(Frequency)(value)
            ? Message.FrequencyChanged({ frequency: value })
            : undefined;
        },
        view: (select) => {
          const shown = select.stateOf("value");
          return contents(h).children(
            select.label(h.div).children("Frequency"),
            select
              .trigger(h.button)
              .children(select.value(h.span).children(shown.label)),
            select.present("content")
              ? select.content(h.div).children(
                  ...frequencies.map((frequency) =>
                    select
                      .item(h.div.key(frequency.value), {
                        value: frequency.value,
                      })
                      .children(frequency.label)
                  )
                )
              : null
          );
        },
      }),
      h.output(summary(h.reads.digest, h.reads.frequency))
    ),
});
