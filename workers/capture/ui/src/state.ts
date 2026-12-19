import { action, query } from "iii-effect-ui";

import { list, saved, transcribe } from "../../src/contracts.ts";

export const captures = query(list, () => ({}), [saved.id]);
export const speech = action(transcribe);
