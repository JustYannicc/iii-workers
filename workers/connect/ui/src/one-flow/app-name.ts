// What connect takes as an app's name, checked before the form sends anything.
const NAME = /^[A-Za-z0-9 .&'+()-]{1,48}$/u;

/** Why an app cannot be called that, if it cannot. */
export const whyNotAppName = (name: string): string | undefined => {
  if (name === "") {
    return "Give the app a name.";
  }
  return NAME.test(name)
    ? undefined
    : "Use up to 48 letters, numbers, spaces or .&'+()- for the name.";
};

/** Room for a number after it, and for the word app. */
const MOST = 40;

/** What an app of a service is called while nobody named it. */
export const ownAppName = (service: string): string =>
  `${service
    .replaceAll(/[^A-Za-z0-9 .&'+()-]/gu, "")
    .slice(0, MOST)
    .trim()} app`.trim();
