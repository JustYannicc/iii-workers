// The handlers for the photo of a saved contact: set where there is none, replaced or removed once
// the person approved it.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { AsksFirst } from "./asks.ts";
import {
  deletePhoto,
  describeDeletePhoto,
  describeReplacePhoto,
  replacePhoto,
  updatePhoto,
} from "./contracts.ts";
import { deletePhotoLine, replacePhotoLine } from "./lines.ts";
import { personAt, stillCalled } from "./people.ts";
import { DETAIL_FIELDS, detailsOf, GooglePerson } from "./person.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

const PhotoAnswer = Schema.Struct({ person: GooglePerson });

const sendPhoto = Effect.fnUntraced(function* sendPhoto(input: {
  readonly account?: string | undefined;
  readonly photo: string;
  readonly resource_name: string;
}) {
  const log = yield* EvlogLogger;
  const { person } = yield* service
    .send({
      account: input.account,
      body: { personFields: DETAIL_FIELDS, photoBytes: input.photo },
      method: "PATCH",
      ...personAt(input.resource_name, ":updateContactPhoto"),
    })
    .pipe(service.as(PhotoAnswer));
  log.set({
    people: {
      photo_bytes: Math.floor((input.photo.length * 3) / 4),
      resource_name: input.resource_name,
    },
  });
  return detailsOf(person);
});

/** The contact's own photos; the photo of a Google profile is not the contact's. */
const ownPhotos = (account: string | undefined, resourceName: string) =>
  service
    .send({
      account,
      method: "GET",
      ...personAt(resourceName),
      query: {
        personFields: "photos",
        sources: "READ_SOURCE_TYPE_CONTACT",
      },
    })
    .pipe(service.as(GooglePerson));

export const updatePhotoLive = implement(updatePhoto, (input) =>
  Effect.gen(function* setPhoto() {
    yield* takesAll(updatePhoto, input);
    const { photos = [] } = yield* ownPhotos(
      input.account,
      input.resource_name
    );
    // Google gives a contact without a photo its default one. An answer with none does not say.
    if (photos.length === 0 || photos.some((each) => each.default !== true)) {
      return yield* new AsksFirst({
        function_id: replacePhoto.id,
        reason: "has_photo",
      });
    }
    return yield* sendPhoto(input);
  })
);

export const replacePhotoLive = implement(replacePhoto, (input) =>
  Effect.gen(function* replace() {
    yield* requirePersonApproval(replacePhoto);
    yield* takesAll(replacePhoto, input);
    yield* stillCalled(input.account, [input.resource_name], [input.name]);
    return yield* sendPhoto(input);
  })
);
export const describeReplacePhotoLive = describing(
  describeReplacePhoto,
  replacePhotoLine
);

export const deletePhotoLive = implement(deletePhoto, (input) =>
  Effect.gen(function* removePhoto() {
    yield* requirePersonApproval(deletePhoto);
    yield* takesAll(deletePhoto, input);
    const log = yield* EvlogLogger;
    yield* stillCalled(input.account, [input.resource_name], [input.name]);
    const { person } = yield* service
      .send({
        account: input.account,
        method: "DELETE",
        ...personAt(input.resource_name, ":deleteContactPhoto"),
        query: { personFields: DETAIL_FIELDS },
      })
      .pipe(service.as(PhotoAnswer));
    log.set({ people: { resource_name: input.resource_name } });
    return detailsOf(person);
  })
);
export const describeDeletePhotoLive = describing(
  describeDeletePhoto,
  deletePhotoLine
);
