export const pollVisible = (page: Document, update: () => void) => {
  const refresh = () => {
    if (!page.hidden) {
      update();
    }
  };
  page.addEventListener("visibilitychange", refresh);
  const timer = setTimeout(refresh, 60_000);
  return () => {
    page.removeEventListener("visibilitychange", refresh);
    clearTimeout(timer);
  };
};

/** Runs `update` once after `ms`, unless `page` is hidden then. Returns what calls it off. */
export const laterIfVisible = (
  page: Document,
  ms: number,
  update: () => void
) => {
  const timer = setTimeout(() => {
    if (!page.hidden) {
      update();
    }
  }, ms);
  return () => {
    clearTimeout(timer);
  };
};
