// The ids a caller hands this backend, checked where they come in. An entity id ends up in a URL
// path (a camera's picture) and in Home Assistant's commands, so only Home Assistant's own shape
// passes: no slash, percent, dot-dot, `?` or `#`, nothing upper case.
import { Effect } from "effect";
import { NotFound } from "smart-home/errors";
import type { Target } from "smart-home/shapes";

/** Home Assistant's entity id: `domain.object_id`, both lower-case letters, digits and `_`. */
const ENTITY = /^[a-z0-9_]+\.[a-z0-9_]+$/u;

/** An area's or a device's id as Home Assistant makes them: a slug or a hex id. */
const PLAIN = /^[A-Za-z0-9_-]+$/u;

export const isEntityId = (id: string) => ENTITY.test(id);

/** The id when it has Home Assistant's shape; NotFound otherwise, since no entity has it. */
export const entityId = (id: string): Effect.Effect<string, NotFound> =>
  isEntityId(id)
    ? Effect.succeed(id)
    : Effect.fail(new NotFound({ id, kind: "entity" }));

/** The ids when every one has Home Assistant's shape; NotFound for the first that does not. */
export const entityIds = (
  ids: readonly string[]
): Effect.Effect<readonly string[], NotFound> => {
  const odd = ids.find((id) => !isEntityId(id));
  return odd === undefined
    ? Effect.succeed(ids)
    : Effect.fail(new NotFound({ id: odd, kind: "entity" }));
};

/** The target when every id in it has the shape of its kind; NotFound for the first that does not. */
export const checkTarget = (
  target: Target | undefined
): Effect.Effect<Target | undefined, NotFound> => {
  const area = target?.areas?.find((id) => !PLAIN.test(id));
  if (area !== undefined) {
    return Effect.fail(new NotFound({ id: area, kind: "area" }));
  }
  const device = target?.devices?.find((id) => !PLAIN.test(id));
  if (device !== undefined) {
    return Effect.fail(new NotFound({ id: device, kind: "device" }));
  }
  return entityIds(target?.entities ?? []).pipe(Effect.as(target));
};
