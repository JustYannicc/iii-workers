// What is null in an answer: secrets, in a record of Grafana's and in the settings of a contact point.
// Data, and pure.
import { Schema } from "effect";

type Json = typeof Schema.Json.Type;
type Row = Readonly<Record<string, Json>>;

export const isList = Schema.is(Schema.Array(Schema.Json));
export const isRow = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isText = Schema.is(Schema.NonEmptyString);

/** Null wherever it stands. */
const BLANK: ReadonlySet<string> = new Set([
  "deleteKey",
  "deleteUrl",
  "lastNotifyAttemptError",
]);
/** The name of a password or a key, wherever it stands; a page's nextToken is none. */
const NAMED =
  /(?:(?:access|api|private|secret)[-_]?key|connection[-_]?string|credentials?|passphrase|passwd|password|pwd|secret|(?<!next[-_]?)token)$|^(?:proxy-)?authorization$|^cookie$/iu;

/** Where an address carries a name or a password: `https://ada:pw@example.com`. */
const SIGN_IN = /:\/\/[^/\s]*@/gu;
/** In a data source's or a plugin's own settings, the name of a key or a password. */
const KEY =
  /(?:connectionstring|credentials?|key|passphrase|passwd|password|pwd|secret|token)$|^httpheadervalue/iu;
const SETTINGS_OF = "jsonData";
/** A parameter of an address that is a key by its name; a dashboard's var-… is none. */
const PARAMETER =
  /(?<name>[?&](?!var-)[^=&#?\s"']*(?:auth|credentials?|key|passwd|password|pwd|secret|sig|signature|token)=)[^&#\s"']+/giu;

const textWithout = (text: string, isSettings: boolean) => {
  // A setting can be the parameters alone, as Prometheus's customQueryParameters is.
  const hasStart = isSettings && !text.startsWith("?");
  const plain = (hasStart ? `?${text}` : text)
    .replaceAll(SIGN_IN, "://[blank]@")
    .replaceAll(PARAMETER, "$<name>[blank]");
  return hasStart ? plain.slice(1) : plain;
};
/** A header or a parameter written as its name beside its value. */
const isNamedPair = ({ key, name, value }: Row) =>
  isText(value) &&
  [key, name].some((called) => isText(called) && NAMED.test(called));

/** An answer of Grafana's without its secrets. */
export const withoutKeys = (value: Json, isSettings = false): Json => {
  if (isList(value)) {
    return value.map((one) => withoutKeys(one, isSettings));
  }
  if (isText(value)) {
    return textWithout(value, isSettings);
  }
  if (!isRow(value)) {
    return value;
  }
  const isPair = isNamedPair(value);
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => {
      const isKey =
        BLANK.has(key) ||
        (isText(inner) && (NAMED.test(key) || (isSettings && KEY.test(key)))) ||
        (isPair && key === "value");
      return [
        key,
        isKey && inner !== ""
          ? null
          : withoutKeys(inner, isSettings || key === SETTINGS_OF),
      ];
    })
  );
};

/**
 * The settings of a contact point that are null, in lowercase: its secrets and the addresses it posts
 * to. Their names are Grafana's own:
 * https://github.com/grafana/alerting/tree/main/receivers and, before 12.3,
 * pkg/services/ngalert/notifier/channels_config/available_channels.go in Grafana's own source
 */
const SETTINGS: ReadonlySet<string> = new Set([
  "access_key",
  "api_key",
  "api_secret",
  "api_token",
  "api_url",
  "apikey",
  "apitoken",
  "apiurl",
  "auth_password",
  "auth_secret",
  "authorization_credentials",
  "basicauthpassword",
  "bot_token",
  "bottoken",
  "brokerurl",
  "cacertificate",
  "client_secret",
  "clientcertificate",
  "clientkey",
  "endpointurl",
  "integrationkey",
  "kafkarestproxy",
  "password",
  "routing_key",
  "secret",
  "secret_key",
  "service_key",
  "token",
  "url",
  "user",
  "user_key",
  "userkey",
  "webhook_url",
]);
// Without decrypt, Grafana answers each setting it marks as a secret with this in place of its value.
const REDACTED = "[REDACTED]";
/** An address with a name or a password in it. */
const SIGNED_IN = /:\/\/[^/\s]*@/u;

/** What stands under a map of headers, at any depth. */
const IN_HEADERS = /(?:^|\.)[^.]*headers?\./iu;

const isSecret = (field: string, path: string, value: string) =>
  value === REDACTED ||
  SETTINGS.has(field.toLowerCase()) ||
  IN_HEADERS.test(path) ||
  SIGNED_IN.test(value);

/** A contact point's settings with every secret null, at any depth, and the dotted path of each. */
export const settingsWithout = (settings: Row) => {
  const secretFields: string[] = [];
  const blanked = (value: Json, field: string, path: string): Json => {
    if (isList(value)) {
      return value.map((one, at) => blanked(one, field, `${path}.${at}`));
    }
    if (isRow(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [
          key,
          blanked(inner, key, path === "" ? key : `${path}.${key}`),
        ])
      );
    }
    if (isText(value) && isSecret(field, path, value)) {
      secretFields.push(path);
      return null;
    }
    return value;
  };
  return {
    settings: Object.fromEntries(
      Object.entries(settings).map(([field, value]) => [
        field,
        blanked(value, field, field),
      ])
    ),
    secretFields,
  };
};

const rowWithout = (point: Row): Json =>
  isRow(point.settings)
    ? { ...point, settings: settingsWithout(point.settings).settings }
    : point;

/** A contact point as Grafana answers it, without its secrets. */
export const contactPointWithout = (point: Json): Json =>
  isRow(point) ? rowWithout(point) : point;
