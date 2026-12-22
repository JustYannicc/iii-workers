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
