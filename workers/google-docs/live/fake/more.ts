// The fake's answers to requests that add parts to a document: headers, footers, footnotes, tabs,
// images already placed, chips and dropdowns.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Predicate, Schema } from "effect";

import type { Doc } from "./model.ts";
import { CHIP, count, fresh, insertAt, RefusedError } from "./model.ts";

type Applier = (doc: Doc, body: unknown) => unknown;
const decode = Schema.decodeUnknownSync;
const Text = Schema.optionalKey(Schema.String);

/** Add a header or a footer; Google refuses a second of the same kind. */
const addSegment =
  (kind: "header" | "footer"): Applier =>
  (doc) => {
    if (Object.values(doc.segments).some((segment) => segment.kind === kind)) {
      throw new RefusedError(`A ${kind} of this type already exists.`);
    }
    const id = fresh(`kix.${kind}`);
    doc.segments[id] = { kind, text: "\n" };
    return kind === "header"
      ? { createHeader: { headerId: id } }
      : { createFooter: { footerId: id } };
  };

const removeSegment =
  (field: "headerId" | "footerId"): Applier =>
  (doc, body) => {
    const id = decode(Schema.Struct({ [field]: Schema.String }))(body)[field];
    if (id === undefined || doc.segments[id] === undefined) {
      throw new RefusedError(`No such ${field}.`);
    }
    doc.segments = Object.fromEntries(
      Object.entries(doc.segments).filter(([key]) => key !== id)
    );
    return {};
  };

/** Put a chip's element where the request says. */
const chip = (doc: Doc, body: unknown, element: Record<string, unknown>) => {
  const index = insertAt(doc, body, CHIP);
  if (index === -1) {
    throw new RefusedError("The fake puts chips in the body only.");
  }
  doc.chips.splice(count(doc.text, CHIP, index - 1), 0, element);
};

const TabProperties = Schema.Struct({
  iconEmoji: Text,
  index: Schema.optionalKey(Schema.Int),
  parentTabId: Text,
  tabId: Text,
  title: Text,
});

const Option = Schema.Struct({ displayValue: Schema.String, optionId: Text });

export const more: Readonly<Record<string, Applier>> = {
  addDocumentTab: (doc, body) => {
    const { tabProperties } = decode(
      Schema.Struct({ tabProperties: TabProperties })
    )(body);
    const tab = {
      index: tabProperties.index ?? doc.tabs.length,
      tabId: fresh("t."),
      title: tabProperties.title ?? "Untitled tab",
      ...(tabProperties.parentTabId === undefined
        ? {}
        : { parentTabId: tabProperties.parentTabId }),
      ...(tabProperties.iconEmoji === undefined
        ? {}
        : { iconEmoji: tabProperties.iconEmoji }),
    };
    doc.tabs.push(tab);
    return {
      addDocumentTab: {
        tabProperties: {
          ...tab,
          nestingLevel: tab.parentTabId === undefined ? 0 : 1,
        },
      },
    };
  },
  createDropdownDefinition: (doc, body) => {
    const { dropdownDefinition } = decode(
      Schema.Struct({
        dropdownDefinition: Schema.Struct({
          dropdownDefinitionId: Text,
          dropdownDefinitionProperties: Schema.Struct({
            options: Schema.Array(Option),
            title: Text,
          }),
        }),
      })
    )(body);
    const id = dropdownDefinition.dropdownDefinitionId ?? fresh("kix.dd");
    const properties = dropdownDefinition.dropdownDefinitionProperties;
    const options = properties.options.map((option) => ({
      displayValue: option.displayValue,
      optionId: option.optionId ?? fresh("dropdownItem.o"),
    }));
    doc.dropdowns[id] = {
      options,
      ...(properties.title === undefined ? {} : { title: properties.title }),
    };
    return {
      createDropdownDefinition: {
        dropdownDefinition: {
          dropdownDefinitionId: id,
          dropdownDefinitionProperties: { ...properties, options },
        },
      },
    };
  },
  createFooter: addSegment("footer"),
  createFootnote: (doc, body) => {
    const id = fresh("kix.footnote");
    chip(doc, body, { footnoteReference: { footnoteId: id } });
    doc.segments[id] = { kind: "footnote", text: " \n" };
    return { createFootnote: { footnoteId: id } };
  },
  createHeader: addSegment("header"),
  deleteDropdownDefinition: (doc, body) => {
    const { dropdownDefinitionId } = decode(
      Schema.Struct({ dropdownDefinitionId: Schema.String })
    )(body);
    if (JSON.stringify(doc.chips).includes(`"${dropdownDefinitionId}"`)) {
      throw new RefusedError("A dropdown still uses this definition.");
    }
    doc.dropdowns = Object.fromEntries(
      Object.entries(doc.dropdowns).filter(
        ([key]) => key !== dropdownDefinitionId
      )
    );
    return {};
  },
  deleteFooter: removeSegment("footerId"),
  deleteHeader: removeSegment("headerId"),
  deletePositionedObject: (doc, body) => {
    const { objectId } = decode(Schema.Struct({ objectId: Schema.String }))(
      body
    );
    if (!doc.positioned.includes(objectId)) {
      throw new RefusedError(`No positioned object ${objectId}.`);
    }
    doc.positioned = doc.positioned.filter((each) => each !== objectId);
    return {};
  },
  deleteTab: (doc, body) => {
    const { tabId } = decode(Schema.Struct({ tabId: Schema.String }))(body);
    if (tabId === "t.0" || !doc.tabs.some((tab) => tab.tabId === tabId)) {
      throw new RefusedError(`The fake cannot delete tab ${tabId}.`);
    }
    doc.tabs = doc.tabs.filter(
      (tab) => tab.tabId !== tabId && tab.parentTabId !== tabId
    );
    return {};
  },
  insertDate: (doc, body) => {
    const { dateElementProperties } = decode(
      Schema.Struct({
        dateElementProperties: Schema.Record(Schema.String, Schema.Unknown),
      })
    )(body);
    chip(doc, body, { dateElement: { dateElementProperties } });
    return {};
  },
  insertDropdown: (doc, body) => {
    const request = decode(
      Schema.Struct({
        dropdownDefinitionId: Schema.String,
        selectedOptionId: Text,
      })
    )(body);
    const definition = doc.dropdowns[request.dropdownDefinitionId];
    if (definition === undefined) {
      throw new RefusedError(
        `No dropdown definition ${request.dropdownDefinitionId}.`
      );
    }
    const dropdownId = fresh("kix.dropdown");
    chip(doc, body, {
      dropdown: {
        dropdownId,
        dropdownProperties: {
          dropdownDefinitionId: request.dropdownDefinitionId,
          selectedOptionId:
            request.selectedOptionId ?? definition.options[0]?.optionId,
        },
      },
    });
    return { insertDropdown: { dropdown: { dropdownId } } };
  },
  insertPerson: (doc, body) => {
    const { personProperties } = decode(
      Schema.Struct({
        personProperties: Schema.Struct({ email: Schema.String, name: Text }),
      })
    )(body);
    chip(doc, body, { person: { personProperties } });
    return {};
  },
  insertRichLink: (doc, body) => {
    const { richLinkProperties } = decode(
      Schema.Struct({
        richLinkProperties: Schema.Struct({ uri: Schema.String }),
      })
    )(body);
    chip(doc, body, {
      richLink: {
        richLinkProperties: {
          ...richLinkProperties,
          title: richLinkProperties.uri,
        },
      },
    });
    return {};
  },
  replaceImage: (doc, body) => {
    const { imageObjectId } = decode(
      Schema.Struct({ imageObjectId: Schema.String, uri: Schema.String })
    )(body);
    if (!doc.images.includes(imageObjectId)) {
      throw new RefusedError(`No image ${imageObjectId}.`);
    }
    return {};
  },
  updateDocumentTabProperties: (doc, body) => {
    const { tabProperties } = decode(
      Schema.Struct({ tabProperties: TabProperties })
    )(body);
    const tab = doc.tabs.find((each) => each.tabId === tabProperties.tabId);
    if (tab === undefined) {
      throw new RefusedError(`No tab ${tabProperties.tabId}.`);
    }
    Object.assign(tab, { ...tabProperties, tabId: tab.tabId });
    return {};
  },
  updateDropdownDefinitionProperties: (doc, body) => {
    const request = decode(
      Schema.Struct({
        dropdownDefinitionId: Schema.String,
        dropdownDefinitionProperties: Schema.Struct({
          options: Schema.optionalKey(Schema.Array(Option)),
          title: Text,
        }),
      })
    )(body);
    const definition = doc.dropdowns[request.dropdownDefinitionId];
    if (definition === undefined) {
      throw new RefusedError(
        `No dropdown definition ${request.dropdownDefinitionId}.`
      );
    }
    const { options, title } = request.dropdownDefinitionProperties;
    if (title !== undefined) {
      definition.title = title;
    }
    if (options !== undefined) {
      definition.options = options.map((option) => ({
        displayValue: option.displayValue,
        optionId: option.optionId ?? fresh("dropdownItem.o"),
      }));
    }
    return {};
  },
  updateDropdownProperties: (doc, body) => {
    const request = decode(
      Schema.Struct({
        dropdownId: Schema.String,
        dropdownProperties: Schema.Struct({ selectedOptionId: Schema.String }),
      })
    )(body);
    const found = doc.chips.find((each) =>
      JSON.stringify(each).includes(`"${request.dropdownId}"`)
    );
    if (found === undefined) {
      throw new RefusedError(`No dropdown ${request.dropdownId}.`);
    }
    // The stored chip itself, not a decoded copy of it.
    const properties = Predicate.hasProperty(
      found.dropdown,
      "dropdownProperties"
    )
      ? found.dropdown.dropdownProperties
      : undefined;
    if (!Predicate.isObject(properties)) {
      throw new RefusedError(`No dropdown ${request.dropdownId}.`);
    }
    Object.assign(properties, request.dropdownProperties);
    return {};
  },
};
