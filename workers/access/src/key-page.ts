import { Schema } from "effect";

export const pageSize = 64;
export const keyId = Schema.String.check(Schema.isUUID(4));
export const kind = Schema.Literals(["short", "static", "tools"]);
export const pageOffset = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 999_999_999 })
);
const entry = Schema.Struct({
  credential: keyId,
  kind,
  expiresAt: Schema.Int.check(Schema.isGreaterThan(0)),
});
export const page = Schema.Struct({
  keys: Schema.Array(entry).check(Schema.isMaxLength(pageSize)),
  next: Schema.NullOr(pageOffset),
});
export type AccessKey = typeof entry.Type;
export type AccessKeyPage = typeof page.Type;
