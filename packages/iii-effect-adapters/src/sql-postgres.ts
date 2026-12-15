// Effect's statement helpers with the placeholders the stock postgres driver binds.
import { Predicate } from "effect";
import { Statement } from "effect/sql";

const escape = Statement.defaultEscape('"');

export const postgresCompiler = (transform?: (name: string) => string) =>
  Statement.makeCompiler({
    dialect: "pg",
    onCustom() {
      throw new TypeError(
        "unsupported custom SQL fragment for the database worker"
      );
    },
    onIdentifier(value, withoutTransform) {
      return escape(
        withoutTransform || transform === undefined ? value : transform(value)
      );
    },
    onRecordUpdate(placeholders, alias, columns, values, returning) {
      const source = `(VALUES ${placeholders}) AS ${alias}${columns}`;
      const binds = values.flat();
      return returning === undefined
        ? [source, binds]
        : [`${source} RETURNING ${returning[0]}`, [...binds, ...returning[1]]];
    },
    placeholder(index, value) {
      // The stock driver sends string parameters as UTF-8 bytes, even for a binary type.
      // Make postgres decode text itself. Otherwise eight digits can become a different int8.
      const marker = `$${index}`;
      if (Predicate.isNumber(value)) {
        return Number.isInteger(value)
          ? `${marker}::int8`
          : `${marker}::float8`;
      }
      if (Predicate.isString(value)) {
        return `${marker}::text`;
      }
      if (Predicate.isBoolean(value)) {
        return `${marker}::boolean`;
      }
      if (Predicate.isBigInt(value)) {
        return `${marker}::text::bigint`;
      }
      if (value instanceof Date) {
        return `${marker}::text::timestamptz`;
      }
      if (value instanceof Uint8Array) {
        return `decode(${marker}::text, 'base64')`;
      }
      return marker;
    },
  });
