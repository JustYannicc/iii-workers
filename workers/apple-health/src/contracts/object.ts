// An export in iii's storage worker, by bucket and key: what every function of this worker that
// is about one export takes.
import { Schema } from "effect";

export const ExportObject = Schema.Struct({
  bucket: Schema.String.check(Schema.isMinLength(1)).annotate({
    description:
      "The storage worker's bucket the export is in: the one APPLE_HEALTH_BUCKET names in this worker's environment, files unless set. Any other is refused.",
  }),
  key: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "The export's key in that bucket, such as export.zip.",
  }),
});
