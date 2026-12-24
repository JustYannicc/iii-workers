// What the worker offers: ChatGPT as a source behind chat-history. The layer finds it by the ids
// every source serves (`sourceContracts`); a person and agents call chat-history's functions, not
// these. ChatGPT offers no way for another program to reach a person's chats, so this source reads
// the data export they ask ChatGPT for.
import { sourceContracts } from "chat-history/contracts";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { ObjectCreated } from "./storage.ts";

const chatgpt = sourceContracts("chatgpt");

export const { describe } = chatgpt;
export const importExport = chatgpt.import;
export const { forgetExports } = chatgpt;

export const onExportUploaded = defineFunction({
  description:
    "Imports an export when one is uploaded under the prefix (the importOnUpload setting). It observes the storage worker's storage::on-object-created for the bucket.",
  id: "chat-history-chatgpt::on-export-uploaded",
  takesMore:
    "iii's storage worker sends the whole event, and would send it again were it refused.",
  input: ObjectCreated,
  internal: true,
  output: Schema.Struct({
    imported: Schema.Boolean.annotate({
      description: "Whether the upload was an export it imported.",
    }),
  }),
});
