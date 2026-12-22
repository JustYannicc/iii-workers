import type { Services } from "./dispatch-attempt.ts";
import type { StatusHolder } from "./runtime.ts";

// A permit alone proves nothing. Only these sidecar replies confirm that
// the attempt reached the provider, even if its stream later breaks.
export const observeClaudeFallback = (
  proxy: Services["proxy"],
  status: Pick<StatusHolder, "claudeFallbackObserved">
): Services["proxy"] => ({
  ...proxy,
  async dispatch(ticket, path, body, signal, fallback, continuous) {
    const response = await proxy.dispatch(
      ticket,
      path,
      body,
      signal,
      fallback,
      continuous
    );
    if (
      fallback !== undefined &&
      (response.status === 200 || response.status === 429)
    ) {
      status.claudeFallbackObserved = true;
    }
    return response;
  },
});
