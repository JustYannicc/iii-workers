// What a GraphQL request selects, read from its documents with graphql-js's own parser rather
// than from the answer: GraphQL lets a caller rename any field with an alias, so no list of
// answer field names can catch a secret coming back. A request that selects a field which can
// hold a credential, or that cannot be read for certain, is refused before it is sent.
import { Kind, parse, visit } from "graphql";

/** Field names that hold a credential in GitLab's schema, or may: by how they end. */
const CREDENTIAL =
  /(?:^value|token|secret|password|apikey|privatekey|signingkey|accesskey|connectionstring|credentials?)$/iu;

/** The keys a GraphQL request may carry; GitLab reads others too (_json runs a batch). */
const KEYS = new Set(["query", "variables", "operationName"]);

/**
 * What a document selects or sends that can hold a credential, by real names: a field it reads,
 * or an argument or input field it fills (a variable's value, an integration's password).
 */
const credentialFieldsOf = (document: string): string[] => {
  const found = new Set<string>();
  const check = (node: { readonly name: { readonly value: string } }) => {
    if (CREDENTIAL.test(node.name.value)) {
      found.add(node.name.value);
    }
  };
  visit(parse(document), {
    [Kind.ARGUMENT]: check,
    [Kind.FIELD]: check,
    [Kind.OBJECT_FIELD]: check,
  });
  return [...found];
};

/** Keys of a request's variables, at any depth, that name a credential. */
const credentialKeysOf = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap(credentialKeysOf);
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, inner]) => [
    ...(CREDENTIAL.test(key) ? [key] : []),
    ...credentialKeysOf(inner),
  ]);
};

/** The variables of a request part: an object, or JSON text of one in an address. */
const variablesOf = (part: unknown): unknown => {
  if (typeof part !== "object" || part === null || !("variables" in part)) {
    return undefined;
  }
  const { variables } = part;
  if (typeof variables !== "string") {
    return variables;
  }
  try {
    return JSON.parse(variables) as unknown;
  } catch {
    return ["(unreadable)"];
  }
};

/** One request part's document, when the part is exactly a GraphQL request. */
const documentOf = (part: unknown): string | undefined => {
  if (typeof part !== "object" || part === null || Array.isArray(part)) {
    return undefined;
  }
  const keys = Object.keys(part);
  return keys.every((key) => KEYS.has(key)) &&
    "query" in part &&
    typeof part.query === "string"
    ? part.query
    : undefined;
};

/**
 * The GraphQL documents of a request: the body's (one, or a batch), or the address's query when
 * there is no body. Anything else, a body beside a query in the address or a key GitLab would
 * read another way, is not a request this function can vouch for: `undefined`.
 */
const documentsOf = (
  body: unknown,
  query: Readonly<Record<string, string>> | undefined
): string[] | undefined => {
  const inQuery = query !== undefined && Object.keys(query).length > 0;
  if (body !== undefined) {
    if (inQuery) {
      return undefined;
    }
    const parts: unknown[] = Array.isArray(body) ? body : [body];
    const documents = parts.map(documentOf);
    return parts.length > 0 && documents.every((one) => one !== undefined)
      ? documents.filter((one) => one !== undefined)
      : undefined;
  }
  const one = documentOf(query);
  return one === undefined ? undefined : [one];
};

/**
 * Why a GraphQL request may not be sent: the credential fields it selects (under any alias, in
 * any fragment) or sends (as an argument, an input field or a variable), or `["(unreadable)"]`
 * for one that cannot be read for certain. Empty when it may.
 */
export const refusedFields = (
  body: unknown,
  query: Readonly<Record<string, string>> | undefined
): string[] => {
  const documents = documentsOf(body, query);
  if (documents === undefined) {
    return ["(unreadable)"];
  }
  const parts: unknown[] = Array.isArray(body) ? body : [body ?? query];
  const sent = parts.flatMap((part) => {
    const variables = variablesOf(part);
    return Array.isArray(variables) && variables[0] === "(unreadable)"
      ? ["(unreadable)"]
      : credentialKeysOf(variables);
  });
  try {
    return [...new Set([...documents.flatMap(credentialFieldsOf), ...sent])];
  } catch {
    return ["(unreadable)"];
  }
};
