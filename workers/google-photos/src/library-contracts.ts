// google-photos as a library behind the photos layer: the backend contract's functions under
// google-photos::photos::*, apart from their handlers (library-backend.ts) so that
// google-photos/contracts carries no handler code.
import { backend } from "photos/backend";

export const contracts = backend("google-photos");
