// What is left out of an answer: secrets, [blank] in what Grafana stores and null in the settings of a
// contact point. Data, and pure.
import { Predicate, Schema } from "effect";

type Json = typeof Schema.Json.Type;
type Row = Readonly<Record<string, Json>>;

export const isList = Schema.is(Schema.Array(Schema.Json));
export const isRow = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isText = Schema.is(Schema.NonEmptyString);

/** What stands in the place of a secret. */
export const MARK = "[blank]";
/** Left out wherever it stands. */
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
    .replaceAll(SIGN_IN, `://${MARK}@`)
    .replaceAll(PARAMETER, `$<name>${MARK}`);
  return hasStart ? plain.slice(1) : plain;
};

// The answer is JSON already: these look at one level of it, not at all below.
const isMany = (value: Json): value is readonly Json[] => Array.isArray(value);
const isFields = (value: Json): value is Row =>
  Predicate.isObject(value) && !Array.isArray(value);
const isSecretName = (called: Json | undefined) =>
  isText(called) && NAMED.test(called);
/** The kinds a dashboard's variable is of. */
const VARIABLES: ReadonlySet<Json | undefined> = new Set([
  "adhoc",
  "constant",
  "custom",
  "datasource",
  "interval",
  "query",
  "textbox",
]);
/** What a row says beside its own name that is as secret as the name: a header's or a variable's value. */
const besideName = ({ key, name, type }: Row): readonly string[] => {
  if (!isSecretName(key) && !isSecretName(name)) {
    return [];
  }
  return VARIABLES.has(type)
    ? ["current", "options", "query", "value"]
    : ["value"];
};

/** An answer of Grafana's without its secrets, and the dotted path of each that was left out. */
export const withoutKeys = (answer: Row) => {
  const blanked: string[] = [];
  /** Every text in a value that is a secret as a whole. */
  const hidden = (value: Json, path: string): Json => {
    if (isText(value)) {
      blanked.push(path);
      return MARK;
    }
    if (isMany(value)) {
      return value.map((one, at) => hidden(one, `${path}.${at}`));
    }
    return isFields(value)
      ? Object.fromEntries(
          Object.entries(value).map(([key, inner]) => [
            key,
            hidden(inner, `${path}.${key}`),
          ])
        )
      : value;
  };
  const cleaned = (value: Json, path: string, isSettings: boolean): Json => {
    if (isMany(value)) {
      return value.map((one, at) => cleaned(one, `${path}.${at}`, isSettings));
    }
    if (isText(value)) {
      const rest = textWithout(value, isSettings);
      if (rest !== value) {
        blanked.push(path);
      }
      return rest;
    }
    return isFields(value) ? fieldsOf(value, `${path}.`, isSettings) : value;
  };
  const fieldsOf = (fields: Row, start: string, isSettings: boolean) => {
    const beside = besideName(fields);
    return Object.fromEntries(
      Object.entries(fields).map(([key, inner]) => {
        const path = `${start}${key}`;
        const isSecret =
          BLANK.has(key) ||
          beside.includes(key) ||
          (isText(inner) && (NAMED.test(key) || (isSettings && KEY.test(key))));
        return [
          key,
          isSecret
            ? hidden(inner, path)
            : cleaned(inner, path, isSettings || key === SETTINGS_OF),
        ];
      })
    );
  };
  return { blanked, clean: fieldsOf(answer, "", false) };
};

/** Why a call that holds one does not go out. */
export const HOLDS_MARK = `it holds ${MARK}, which stands where a password, a key or a token was left out of a read: sent back, it would take the secret's place. A person makes this change in Grafana`;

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
