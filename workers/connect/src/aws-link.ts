// The page AWS sends a person to in a device sign-in, as connect shows it. AWS names the page in
// StartDeviceAuthorization's answer, and connect builds its own link from the parts it knows: an
// https host AWS documents for its sign-in pages, and what that kind of page needs to open with
// the code filled in. Everything else in AWS's link is left out, and a link of no known form
// gives none.
//
// The forms, each seen from AWS or in its documentation:
// - the sign-in platform: https://<region>.signin.aws/platform/authorize?request_uri=<urn>
//   &identitystore_id=<id>. The pushed request holds the code, so the link names none;
// - an access portal: https://<name>.awsapps.com/start/#/device?user_code=<code>, and the
//   regional portals with no /start;
// - the first device page: https://device.sso.<region>.amazonaws.com/?user_code=<code>.
//
// The hosts are those of AWS's allow lists for the access portal: "Update firewalls and gateways to
// allow access to the AWS access portal" in the IAM Identity Center user guide, and the Identity
// Center pages of the GovCloud (US), China and European Sovereign Cloud guides.
const REGION = "[a-z]{2,4}(?:-[a-z]+)+-\\d";
const NAME = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";

const hosts = (...forms: readonly string[]) =>
  new RegExp(`^(?:${forms.join("|")})$`, "u");

const DEVICE_HOST = hosts(
  `device\\.sso\\.${REGION}\\.amazonaws\\.(?:com|com\\.cn|cn|eu)`,
  `device\\.sso\\.${REGION}\\.api\\.(?:aws|amazonwebservices\\.com\\.cn|amazonwebservices\\.eu)`
);

const PORTAL_HOST = hosts(
  `${NAME}\\.awsapps\\.com`,
  `start\\.(?:${REGION}\\.)?us-gov-home\\.awsapps\\.com`,
  `start\\.(?:${REGION}\\.)?home\\.awsapps\\.cn`,
  `${NAME}\\.${REGION}\\.portal\\.amazonaws\\.(?:com|com\\.cn|eu)`,
  `${NAME}\\.portal\\.${REGION}\\.app\\.(?:aws|amazonwebservices\\.com\\.cn|amazonwebservices\\.eu)`
);

const PLATFORM_HOST = hosts(
  `${REGION}\\.(?:sso\\.)?signin\\.(?:aws|amazonaws\\.cn)`,
  `(?:${REGION}\\.)?(?:sso\\.)?signin\\.amazonaws-eusc\\.eu`,
  `(?:${REGION}\\.)?signin\\.aws\\.amazon\\.com`,
  `${REGION}\\.(?:sso\\.)?signin(?:-fips)?\\.amazonaws-us-gov\\.com`
);

/** A portal's own path: none, /start, or a GovCloud or China portal's /directory/<name>. */
const PORTAL_PATH = /^\/(?:start\/?|directory\/[A-Za-z0-9-]{1,64}\/?)?$/u;

/** The portal's device page, with or without a code of its own. */
const PORTAL_PAGE = /^#\/device(?:\?|$)/u;

const PLATFORM_PATH = "/platform/authorize";

/** A pushed authorization request (RFC 9126) as a query holds it, its colons escaped or not. */
const REQUEST_URI =
  /^urn(?::|%3a)ietf(?::|%3a)params(?::|%3a)oauth(?::|%3a)request_uri(?::|%3a)(?:[a-z0-9._~+/=:-]|%2b|%2f|%3a|%3d){1,4096}$/iu;

const IDENTITY_STORE = /^[A-Za-z0-9-]{1,64}$/u;

/** A user code as AWS hands one out (WXYZ-1234): letters and digits in dash-joined groups. */
const USER_CODE = /^[A-Za-z0-9]{1,16}(?:-[A-Za-z0-9]{1,16}){0,3}$/u;

/** The longest user code connect shows. */
const MOST_USER_CODE = 32;

/** Whether a user code is one connect shows: letters, digits and dashes, at most 32. */
export const isUserCode = (code: string): boolean =>
  code.length <= MOST_USER_CODE && USER_CODE.test(code);

/** The values a query gives a name, as written: decoding would turn a `+` into a space. */
const written = (search: string, name: string): readonly string[] =>
  search
    .slice(1)
    .split("&")
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1));

/** The sign-in platform's page: the pushed request and the identity store, and nothing else. */
const platformLink = ({
  hostname,
  pathname,
  search,
}: URL): string | undefined => {
  const [request, ...moreRequests] = written(search, "request_uri");
  const [store, ...moreStores] = written(search, "identitystore_id");
  if (
    pathname !== PLATFORM_PATH ||
    request === undefined ||
    !REQUEST_URI.test(request) ||
    (store !== undefined && !IDENTITY_STORE.test(store)) ||
    moreRequests.length + moreStores.length > 0
  ) {
    return undefined;
  }
  const from = store === undefined ? "" : `&identitystore_id=${store}`;
  return `https://${hostname}${PLATFORM_PATH}?request_uri=${request}${from}`;
};

/** A query's name as AWS writes them; a code, in capitals, is never one. */
const QUERY_NAME = /^[a-z][a-z_]{1,31}$/u;

/**
 * The names in a sign-in platform link's query that connect leaves out, for the log: were one of
 * them needed, AWS's page would not open.
 */
export const leftOutOf = (given: string): readonly string[] => {
  const url = URL.parse(given);
  if (url === null || !PLATFORM_HOST.test(url.hostname)) {
    return [];
  }
  return [...url.searchParams.keys()].flatMap((name) => {
    if (name === "request_uri" || name === "identitystore_id") {
      return [];
    }
    return [QUERY_NAME.test(name) ? name : "*"];
  });
};

/** Whether an address is plain https: no user, no password and no port. */
const isPlainHttps = (url: URL): boolean =>
  url.protocol === "https:" &&
  url.username === "" &&
  url.password === "" &&
  url.port === "";

const linkOf = (given: string, userCode: string): string | undefined => {
  const url = URL.parse(given);
  if (url === null || !isPlainHttps(url)) {
    return undefined;
  }
  const { hash, hostname, pathname } = url;
  if (PLATFORM_HOST.test(hostname)) {
    return platformLink(url);
  }
  if (DEVICE_HOST.test(hostname)) {
    return `https://${hostname}/?user_code=${userCode}`;
  }
  return PORTAL_HOST.test(hostname) &&
    PORTAL_PATH.test(pathname) &&
    PORTAL_PAGE.test(hash)
    ? `https://${hostname}${pathname}#/device?user_code=${userCode}`
    : undefined;
};

/**
 * The link connect shows for a device sign-in, from the first of AWS's links it knows and the user
 * code. None when it knows neither, or when the code is not a user code.
 */
export const deviceLink = (
  given: readonly string[],
  userCode: string
): string | undefined => {
  if (!isUserCode(userCode)) {
    return undefined;
  }
  for (const each of given) {
    const link = linkOf(each, userCode);
    if (link !== undefined) {
      return link;
    }
  }
  return undefined;
};

/** Words in AWS's host names that name no customer. */
const HOST_WORDS = new Set([
  "amazon",
  "amazonaws",
  "amazonaws-eusc",
  "amazonaws-us-gov",
  "amazonwebservices",
  "api",
  "app",
  "auth",
  "aws",
  "awsapps",
  "cn",
  "com",
  "console",
  "device",
  "eu",
  "home",
  "identitycenter",
  "login",
  "oidc",
  "portal",
  "signin",
  "signin-fips",
  "sso",
  "start",
  "us-gov-home",
]);

/** A region by AWS's own words for one: a portal's chosen name can have a region's shape. */
const AWS_REGION =
  /^(?:af|ap|ca|cn|eu|eusc-de|il|me|mx|sa|us|us-gov)-(?:central|(?:north|south)(?:east|west)?|east|west)-\d$/u;

const LABEL = /^[a-z0-9-]{1,63}$/u;

/**
 * Why a link of AWS's was refused, for the log: its host, and what about it connect does not know.
 * Never its path, query or code. A label is a `*` unless it is one of AWS's own words, a region or
 * part of the domain at the end, and always when the portal's own address has it as a name.
 */
export const refusedLink = (given: string, startUrl: string): string => {
  const url = URL.parse(given);
  if (url === null) {
    return "it is not an address";
  }
  const [portal = "", ...rest] = URL.parse(startUrl)?.hostname.split(".") ?? [];
  const labels = url.hostname.split(".");
  const isShown = (label: string, index: number) =>
    label !== portal &&
    LABEL.test(label) &&
    (HOST_WORDS.has(label) ||
      AWS_REGION.test(label) ||
      (index >= labels.length - 2 && !rest.includes(label)));
  const shown = labels.map((label, index) =>
    isShown(label, index) ? label : "*"
  );
  const host = `host ${shown.join(".")}`;
  if (!isPlainHttps(url)) {
    return `${host}, not plain https`;
  }
  const isKnown = [DEVICE_HOST, PORTAL_HOST, PLATFORM_HOST].some((form) =>
    form.test(url.hostname)
  );
  return isKnown
    ? `${host}, a path or query connect does not know there`
    : `${host}, not a sign-in host connect knows`;
};
