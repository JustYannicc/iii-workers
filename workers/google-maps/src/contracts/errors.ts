/* oxlint-disable max-classes-per-file -- the worker's own failures, beside connect's shared ones. */
// The failures this worker adds to what connect's kit gives every service.
import { Schema } from "effect";

/**
 * Something a person can do in Google Maps that the Maps Platform API does not offer, because it
 * is the person's own Maps data or lives in their Google account rather than behind a key. The
 * function stands under the name it will keep, and says which route will do it.
 */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { capability: Schema.String, route: Schema.String }
) {
  override get message() {
    return `The Google Maps Platform API does not offer ${this.capability}; planned route: ${this.route}.`;
  }
}

/** A route asks for things Google does not offer together. */
export class CannotCombine extends Schema.TaggedError<CannotCombine>()(
  "CannotCombine",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}

/**
 * A matrix asks for more trips than the `matrixTripsMost` setting allows, or by transit for more
 * than Google computes at once. Nothing was sent or spent.
 */
export class TooManyTrips extends Schema.TaggedError<TooManyTrips>()(
  "TooManyTrips",
  {
    asked: Schema.Int,
    // A caller gets a failure's fields and not its message, so what to do is a field.
    how: Schema.tag(
      "Split it into matrices of at most `most` trips (origins times destinations), or ask for fewer places."
    ),
    most: Schema.Int,
  }
) {
  override get message() {
    return `This matrix can have at most ${this.most} trips, origins times destinations (the matrixTripsMost setting, and never more than 100 by transit); it asks for ${this.asked}. ${this.how}`;
  }
}

/**
 * Something a person does in Google Maps that no route can do for an agent: it happens on the
 * person's phone, from where the phone is. The function stands so an agent sees why, and what to
 * do instead.
 */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { capability: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.capability} cannot be done from here: ${this.reason}`;
  }
}
