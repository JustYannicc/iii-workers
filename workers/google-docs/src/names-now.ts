import { ServiceRefused } from "connect/service";
// The named ranges and dropdown lists of a document, read before one is deleted or
// replaced, so the answer can
// hand back what a person needs to make it again: Google does not say that a document's version
// history keeps them. The deletion then goes out at the revision read.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#DocumentTab
import { Effect, Schema } from "effect";

import { service } from "./service.ts";

const Text = Schema.optionalKey(Schema.String);
const Index = Schema.optionalKey(Schema.Int);

const Names = Schema.Struct({
  dropdownDefinitions: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        dropdownDefinitionProperties: Schema.optionalKey(
          Schema.Struct({
            options: Schema.optionalKey(
              Schema.Array(
                Schema.Struct({
                  displayValue: Text,
                  optionId: Schema.String,
                  textStyle: Schema.optionalKey(
                    Schema.Record(Schema.String, Schema.Json)
                  ),
                })
              )
            ),
            title: Text,
          })
        ),
      })
    )
  ),
  namedRanges: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        namedRanges: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              name: Schema.String,
              namedRangeId: Schema.String,
              ranges: Schema.optionalKey(
                Schema.Array(
                  Schema.Struct({
                    endIndex: Index,
                    segmentId: Text,
                    startIndex: Index,
                  })
                )
              ),
            })
          )
        ),
      })
    )
  ),
});

interface NamedTab {
  readonly childTabs?: readonly NamedTab[];
  readonly documentTab?: typeof Names.Type;
  readonly tabProperties?: { readonly tabId?: string };
}
const NamedTabSchema: Schema.Codec<NamedTab, unknown> = Schema.Struct({
  childTabs: Schema.optionalKey(
    Schema.Array(Schema.suspend(() => NamedTabSchema))
  ),
  documentTab: Schema.optionalKey(Names),
  tabProperties: Schema.optionalKey(Schema.Struct({ tabId: Text })),
});

const Document = Schema.Struct({
  revisionId: Text,
  tabs: Schema.optionalKey(Schema.Array(NamedTabSchema)),
});

const flat = (tabs: readonly NamedTab[]): readonly NamedTab[] =>
  tabs.flatMap((tab) => [tab, ...flat(tab.childTabs ?? [])]);

const namesOf = ({ documentTab, tabProperties }: NamedTab) => {
  const id = tabProperties?.tabId ?? "";
  return {
    dropdowns: Object.entries(documentTab?.dropdownDefinitions ?? {}).map(
      ([definition_id, { dropdownDefinitionProperties }]) => ({
        definition_id,
        options: (dropdownDefinitionProperties?.options ?? []).map(
          (option) => ({
            display_value: option.displayValue ?? "",
            option_id: option.optionId,
            text_style: option.textStyle ?? null,
          })
        ),
        title: dropdownDefinitionProperties?.title ?? null,
      })
    ),
    id,
    ranges: Object.values(documentTab?.namedRanges ?? {}).flatMap(
      ({ namedRanges = [] }) =>
        namedRanges.map(({ name, namedRangeId, ranges = [] }) => ({
          name,
          named_range_id: namedRangeId,
          ranges: ranges.map((range) => ({
            end_index: range.endIndex ?? 0,
            segment_id: range.segmentId ?? null,
            start_index: range.startIndex ?? 0,
            tab_id: id,
          })),
        }))
    ),
  };
};

/** Every tab's named ranges and dropdown lists, the first tab first, and the revision to change. */
export const namesNow = (input: {
  readonly account?: string | undefined;
  readonly document_id: string;
  readonly required_revision_id?: string | undefined;
}) =>
  service
    .send({
      account: input.account,
      method: "GET",
      params: { document_id: input.document_id },
      path: "/v1/documents/{document_id}",
      query: { includeTabsContent: true },
    })
    .pipe(
      service.as(Document),
      Effect.map(({ revisionId, tabs = [] }) => ({
        // The caller's own revision goes first: they may have read the document earlier.
        required_revision_id: input.required_revision_id ?? revisionId,
        tabs: flat(tabs).map(namesOf),
      }))
    );

/** A dropdown list of a tab as it is now, and the revision to change. */
export const theDropdownNow = Effect.fnUntraced(function* theDropdownNow(
  input: Parameters<typeof namesNow>[0] & {
    readonly definition_id: string;
    readonly tab_id?: string | undefined;
  }
) {
  const { required_revision_id, tabs } = yield* namesNow(input);
  const tab =
    input.tab_id === undefined
      ? tabs[0]
      : tabs.find(({ id }) => id === input.tab_id);
  const before = tab?.dropdowns.find(
    ({ definition_id }) => definition_id === input.definition_id
  );
  if (before === undefined) {
    return yield* new ServiceRefused({
      reason:
        "the tab has no dropdown definition of that id, and nothing was changed",
      service: service.service.name,
      status: 404,
    });
  }
  return { before, target: { ...input, required_revision_id } };
});
