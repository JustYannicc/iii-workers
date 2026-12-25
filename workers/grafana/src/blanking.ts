// What a person stored in Grafana, without what may be a secret. A plugin nobody here knows can keep a
// key in its queries under any name, so of such a query only the fields that are known are handed on;
// elsewhere a value goes by its name. Pure.
import { Option, Predicate, Schema } from "effect";

import {
  AROUND_SPEC,
  besideName,
  hasOnly,
  holdsQuery,
  isAround,
  isList,
  isRow,
  isSecretPair,
  KEPT,
  kindOf,
  KNOWN_KINDS,
  OF_ANNOTATION,
  OF_DATASOURCE,
  SIGNED,
} from "./query-fields.ts";
import type { Json, Row } from "./query-fields.ts";
import {
  errorSaid,
  isHarmless,
  isHeaders,
  isParameters,
  isSecretName,
  isText,
  MARK,
  textWithout,
} from "./secret-names.ts";

const readJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

interface Around {
  /** Whether it is inside a query whose fields are known, where `params` are an expression's. */
  readonly isKnown: boolean;
  readonly isSettings: boolean;
  /** The kind of data source what is around says; empty for one it does not say. */
  readonly kind: string;
}

/** Whether a field holds headers or parameters; one `header` alone may be a table's, a text. */
const isKeptByName = (key: string, inner: Json, { isKnown }: Around) =>
  (isHeaders(key) && (!isText(inner) || key.endsWith("s"))) ||
  (isParameters(key) && !isKnown);

/** A row with each of its fields made anew. */
const mapped = (
  row: Row,
  path: string,
  to: (inner: Json, key: string, at: string) => Json
): Row =>
  Object.fromEntries(
    Object.entries(row).map(([key, inner]) => [
      key,
      to(inner, key, path === "" ? key : `${path}.${key}`),
    ])
  );

/** An answer of Grafana's without its secrets, and the dotted path of each that was left out. */
export const withoutKeys = (answer: Row, kind = "") => {
  const blanked: string[] = [];
  const blank = (path: string) => {
    blanked.push(path);
    return MARK;
  };

  /** Nothing of a value but its form: what is true or false is no secret. */
  const hidden = (value: Json, path: string): Json => {
    if (isText(value) || Predicate.isNumber(value)) {
      return blank(path);
    }
    if (isList(value)) {
      return value.map((one, at) => hidden(one, `${path}.${at}`));
    }
    return isRow(value)
      ? mapped(value, path, (inner, _key, at) => hidden(inner, at))
      : value;
  };
  const cleanText = (
    text: string,
    path: string,
    around: Around,
    areParameters = false
  ): string => {
    if (/^\s*[[{]/u.test(text)) {
      const inner = Option.getOrUndefined(readJson(text));
      if (isList(inner) || isRow(inner)) {
        const before = blanked.length;
        const rest = clean(inner, path, around);
        return blanked.length === before ? text : JSON.stringify(rest);
      }
    }
    const rest = textWithout(text, areParameters);
    if (rest !== text) {
      blank(path);
    }
    return rest;
  };

  /** Headers or parameters, however they are kept: only what is harmless by its name has its value. */
  const named = (value: Json, path: string, around: Around): Json => {
    const beside = (name: Json | undefined, inner: Json, at: string) =>
      isText(name) && isHarmless(name)
        ? clean(inner, at, around)
        : hidden(inner, at);
    const one = (item: Json, at: string): Json => {
      if (isList(item)) {
        const [name, inner] = item;
        return item.length === 2 && isText(name) && inner !== undefined
          ? [name, beside(name, inner, `${at}.1`)]
          : hidden(item, at);
      }
      if (!isRow(item)) {
        return isText(item) ? blank(at) : item;
      }
      const title = ["key", "name", "header", "field"].find(
        (key) => isText(item[key]) && item.value !== undefined
      );
      return mapped(item, at, (inner, key, inside) =>
        key === title
          ? inner
          : beside(title === undefined ? key : item[title], inner, inside)
      );
    };
    return isList(value)
      ? value.map((item, at) => one(item, `${path}.${at}`))
      : one(value, path);
  };

  const datasourceOf = (value: Json, path: string, around: Around): Json =>
    isRow(value)
      ? mapped(value, path, (inner, key, at) =>
          OF_DATASOURCE.has(key) ? inner : hidden(inner, at)
        )
      : clean(value, path, around);

  /** Of a query of a kind nobody here knows, the fields that are. */
  const known = (
    row: Row,
    path: string,
    keeps: ReadonlySet<string>,
    around: Around
  ) =>
    mapped(row, path, (inner, key, at) => {
      if (key === "datasource") {
        return datasourceOf(inner, at, around);
      }
      if (keeps.has(key) && !isList(inner) && !isRow(inner)) {
        return isText(inner) ? cleanText(inner, at, around) : inner;
      }
      return hidden(inner, at);
    });

  const queryOf = (
    row: Row,
    path: string,
    around: Around,
    keeps = KEPT
  ): Json => {
    if (isRow(row.spec) && isText(row.kind) && hasOnly(row, AROUND_SPEC)) {
      const inside = isText(row.group) ? row.group : row.kind;
      return mapped(row, path, (inner, key, at) => {
        if (key === "spec" && isRow(inner)) {
          return queryOf(inner, at, { ...around, kind: inside });
        }
        return key === "datasource" ? datasourceOf(inner, at, around) : inner;
      });
    }
    const inside = { ...around, kind: kindOf(row) ?? around.kind };
    if (KNOWN_KINDS.has(inside.kind)) {
      return fieldsOf(row, path, { ...inside, isKnown: true });
    }
    return keeps === OF_ANNOTATION && isRow(row.target)
      ? {
          ...known({ ...row, target: "" }, path, keeps, inside),
          target: queryOf(row.target, `${path}.target`, inside),
        }
      : known(row, path, keeps, inside);
  };

  const clean = (value: Json, path: string, around: Around): Json => {
    if (isText(value)) {
      return cleanText(value, path, around);
    }
    if (isList(value)) {
      return value.map((one, at) => {
        const inside = `${path}.${at}`;
        return isSecretPair(one)
          ? [one[0], hidden(one[1], `${inside}.1`)]
          : clean(one, inside, around);
      });
    }
    return isRow(value) ? rowOf(value, path, around) : value;
  };
  /** An annotation on a dashboard, which asks a data source as a panel does. */
  const annotationOf = (row: Row, path: string, around: Around): Json => {
    if (!isRow(row.query)) {
      return queryOf(row, path, around, OF_ANNOTATION);
    }
    // A newer dashboard's: what is of the data source stands in options too.
    return mapped(row, path, (inner, key, at) => {
      if (key === "query" && isRow(inner)) {
        return queryOf(inner, at, around);
      }
      if (key === "datasource") {
        return datasourceOf(inner, at, around);
      }
      return OF_ANNOTATION.has(key) || key === "filter"
        ? clean(inner, at, around)
        : hidden(inner, at);
    });
  };
  const annotationsOf = (row: Row, path: string, around: Around): Json =>
    mapped(row, path, (list, name, at) =>
      name === "list" && isList(list)
        ? list.map((one, nth) =>
            isRow(one)
              ? annotationOf(one, `${at}.${nth}`, around)
              : clean(one, `${at}.${nth}`, around)
          )
        : clean(list, at, around)
    );
  const rowOf = (row: Row, path: string, around: Around): Json => {
    if (isText(row.iconColor) && row.enable !== undefined) {
      return annotationOf(row, path, around);
    }
    return isText(row.refId) && !isAround(row)
      ? queryOf(row, path, around)
      : fieldsOf(row, path, {
          ...around,
          kind: kindOf(row) ?? around.kind,
        });
  };

  const fieldOf = (
    row: Row,
    key: string,
    inner: Json,
    path: string,
    around: Around
  ): Json => {
    if (isText(inner) && /error$/iu.test(key)) {
      const said = errorSaid(inner);
      if (said !== inner) {
        blank(path);
      }
      return said;
    }
    // A table's columns by name: a name there says nothing of what stands beside it.
    if (key.endsWith("ByName") && isRow(inner)) {
      return mapped(inner, path, (one, _name, at) => clean(one, at, around));
    }
    if (isKeptByName(key, inner, around)) {
      return isText(inner) && isParameters(key)
        ? cleanText(inner, path, around, true)
        : named(inner, path, around);
    }
    if (key === "annotations" && isRow(inner) && isList(inner.list)) {
      return annotationsOf(inner, path, around);
    }
    if (isRow(inner) && holdsQuery(row, key)) {
      return queryOf(inner, path, around);
    }
    if (isList(inner) && (key === "targets" || key === "queries")) {
      return inner.map((one, at) => {
        const inside = `${path}.${at}`;
        return isRow(one) && !isAround(one) && one.kind !== "PanelQuery"
          ? queryOf(one, inside, around)
          : clean(one, inside, around);
      });
    }
    return clean(inner, path, {
      ...around,
      isSettings: around.isSettings || key === "jsonData",
    });
  };
  const fieldsOf = (row: Row, path: string, around: Around) => {
    const beside = besideName(row);
    return mapped(row, path, (inner, key, at) => {
      const isSecret =
        beside.includes(key) ||
        key === "deleteUrl" ||
        key === "deleteKey" ||
        (isSecretName(key, around.isSettings) && !SIGNED.has(inner));
      return isSecret
        ? hidden(inner, at)
        : fieldOf(row, key, inner, at, around);
    });
  };
  return {
    blanked,
    clean: fieldsOf(answer, "", {
      isKnown: KNOWN_KINDS.has(kind),
      isSettings: false,
      kind: kindOf(answer) ?? kind,
    }),
  };
};

/** A text as a read hands it back. */
export const asRead = (text: string) => withoutKeys({ text }).clean.text;
