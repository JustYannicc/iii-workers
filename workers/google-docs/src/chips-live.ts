import { given, ServiceRefused } from "connect/service";
// The handlers of smart chips: one batchUpdate request each, the dropdown ones reading back the
// ids Google made.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/response
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { edit, one, replied, where } from "./batch.ts";
import {
  createDropdownDefinition,
  deleteDropdownDefinition,
  insertDate,
  insertDropdown,
  insertPerson,
  insertRichLink,
  selectDropdown,
  updateDropdownDefinition,
} from "./chips.ts";
import { namesNow } from "./names-now.ts";
import { service } from "./service.ts";
import { theDocumentNow } from "./threads-now.ts";

export const insertPersonLive = implement(insertPerson, (input) =>
  Effect.gen(function* mention() {
    yield* requirePersonApproval(insertPerson);
    const { target } = yield* theDocumentNow(input);
    return yield* one(target, {
      insertPerson: {
        personProperties: given({ email: input.email, name: input.name }),
        ...where(input.index, input),
      },
    });
  })
);

export const insertDateLive = implement(insertDate, (input) =>
  one(input, {
    insertDate: {
      dateElementProperties: given({
        dateFormat: input.date_format,
        locale: input.locale,
        timeFormat: input.time_format,
        timeZoneId: input.time_zone,
        timestamp: input.timestamp,
      }),
      ...where(input.index, input),
    },
  })
);

export const insertRichLinkLive = implement(insertRichLink, (input) =>
  one(input, {
    insertRichLink: {
      richLinkProperties: { uri: input.uri },
      ...where(input.index, input),
    },
  })
);

const optionsOf = (
  options: readonly { display_value: string; option_id?: string | undefined }[]
) =>
  options.map((option) =>
    given({ displayValue: option.display_value, optionId: option.option_id })
  );

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#DropdownDefinition
const DefinitionReply = Schema.Struct({
  createDropdownDefinition: Schema.Struct({
    dropdownDefinition: Schema.Struct({
      dropdownDefinitionId: Schema.String,
      dropdownDefinitionProperties: Schema.optionalKey(
        Schema.Struct({
          options: Schema.optionalKey(
            Schema.Array(
              Schema.Struct({
                displayValue: Schema.optionalKey(Schema.String),
                optionId: Schema.String,
              })
            )
          ),
        })
      ),
    }),
  }),
});

export const createDropdownDefinitionLive = implement(
  createDropdownDefinition,
  (input) =>
    Effect.gen(function* define() {
      const { edited, replies } = yield* edit(input, [
        {
          createDropdownDefinition: {
            dropdownDefinition: {
              dropdownDefinitionProperties: given({
                options: optionsOf(input.options),
                title: input.title,
              }),
              ...given({ dropdownDefinitionId: input.definition_id }),
            },
            ...given({ tabId: input.tab_id }),
          },
        },
      ]);
      const made = (yield* replied(replies, DefinitionReply))
        .createDropdownDefinition.dropdownDefinition;
      return {
        ...edited,
        definition_id: made.dropdownDefinitionId,
        options: (made.dropdownDefinitionProperties?.options ?? []).map(
          (option) => ({
            display_value: option.displayValue ?? "",
            option_id: option.optionId,
          })
        ),
      };
    })
);

export const updateDropdownDefinitionLive = implement(
  updateDropdownDefinition,
  (input) => {
    const properties = given({
      options:
        input.options === undefined ? undefined : optionsOf(input.options),
      title: input.title,
    });
    return one(input, {
      updateDropdownDefinitionProperties: {
        dropdownDefinitionId: input.definition_id,
        dropdownDefinitionProperties: properties,
        fields: Object.keys(properties).join(","),
        ...given({
          selectedOptionIdReplacements: input.replacements,
          tabId: input.tab_id,
        }),
      },
    });
  }
);

export const deleteDropdownDefinitionLive = implement(
  deleteDropdownDefinition,
  (input) =>
    Effect.gen(function* remove() {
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
      const edited = yield* one(
        { ...input, required_revision_id },
        {
          deleteDropdownDefinition: given({
            dropdownDefinitionId: input.definition_id,
            tabId: input.tab_id,
          }),
        }
      );
      return { ...edited, before };
    })
);

const DropdownReply = Schema.Struct({
  insertDropdown: Schema.Struct({
    dropdown: Schema.Struct({ dropdownId: Schema.String }),
  }),
});

export const insertDropdownLive = implement(insertDropdown, (input) =>
  Effect.gen(function* insert() {
    const { edited, replies } = yield* edit(input, [
      {
        insertDropdown: {
          dropdownDefinitionId: input.definition_id,
          ...given({ selectedOptionId: input.option_id }),
          ...where(input.index, input),
        },
      },
    ]);
    const reply = yield* replied(replies, DropdownReply);
    return { ...edited, dropdown_id: reply.insertDropdown.dropdown.dropdownId };
  })
);

export const selectDropdownLive = implement(selectDropdown, (input) =>
  one(input, {
    updateDropdownProperties: {
      dropdownId: input.dropdown_id,
      dropdownProperties: { selectedOptionId: input.option_id },
      fields: "selectedOptionId",
      ...given({ tabId: input.tab_id }),
    },
  })
);

export const chipHandlers = [
  insertPersonLive,
  insertDateLive,
  insertRichLinkLive,
  createDropdownDefinitionLive,
  updateDropdownDefinitionLive,
  deleteDropdownDefinitionLive,
  insertDropdownLive,
  selectDropdownLive,
] as const;
