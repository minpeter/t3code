import * as Predicate from "effect/Predicate";
import { Tool } from "effect/ai";

type Json = unknown;
type JsonObject = { [key: string]: Json };

const isNullSchema = (value: Json) =>
  Predicate.isObject(value) && value.type === "null" && Object.keys(value).length === 1;

const isBareAnyOf = (value: Json): value is { anyOf: Array<Json> } =>
  Predicate.isObject(value) && Array.isArray(value.anyOf) && Object.keys(value).length === 1;

// A `Schema.fromJsonString` fallback. Advertised beside object shapes, it invites stringified input.
const isJsonStringSchema = (value: Json) =>
  Predicate.isObject(value) &&
  value.type === "string" &&
  value.contentMediaType === "application/json";

const SAFE_INTEGER_BOUNDS: Record<string, number> = {
  maximum: Number.MAX_SAFE_INTEGER,
  minimum: Number.MIN_SAFE_INTEGER,
};

// Gemini rejects function declarations whose enums hold anything but strings.
const isNonStringEnum = (key: string, value: Json) =>
  key === "enum" && Array.isArray(value) && value.some((item) => typeof item !== "string");

const tagOf = (branch: JsonObject, key: string): Json => {
  const property = Predicate.isObject(branch.properties) ? branch.properties[key] : undefined;
  return Predicate.isObject(property) && Array.isArray(property.enum) && property.enum.length === 1
    ? property.enum[0]
    : undefined;
};

const mergeStringEnumWithBareString = (branches: ReadonlyArray<Json>): JsonObject | undefined => {
  if (branches.length < 2) return undefined;
  let hasBareString = false;
  for (const branch of branches) {
    if (!Predicate.isObject(branch) || branch.type !== "string") return undefined;
    const keys = Object.keys(branch);
    if (keys.length === 1) hasBareString = true;
    else if (!(keys.length === 2 && Array.isArray(branch.enum))) return undefined;
  }
  return hasBareString ? { type: "string" } : undefined;
};

const mergeNumericRanges = (branches: ReadonlyArray<Json>): JsonObject | undefined => {
  if (branches.length < 2) return undefined;
  const first = branches[0];
  if (!Predicate.isObject(first) || (first.type !== "integer" && first.type !== "number")) {
    return undefined;
  }
  const type = first.type;
  const mins: Array<number> = [];
  const maxs: Array<number> = [];
  for (const branch of branches) {
    if (!Predicate.isObject(branch) || branch.type !== type) return undefined;
    for (const [key, value] of Object.entries(branch)) {
      if (key === "type") continue;
      if (key === "minimum" && typeof value === "number") mins.push(value);
      else if (key === "maximum" && typeof value === "number") maxs.push(value);
      else return undefined;
    }
  }
  return {
    type,
    ...(mins.length === branches.length ? { minimum: Math.min(...mins) } : {}),
    ...(maxs.length === branches.length ? { maximum: Math.max(...maxs) } : {}),
  };
};

const simplifyAnyOf = (branches: ReadonlyArray<Json>): JsonObject | undefined => {
  if (branches.length === 1) return Predicate.isObject(branches[0]) ? branches[0] : undefined;
  return (
    mergeTaggedObjects(branches) ??
    preferObjectMapOverItemArray(branches) ??
    mergeStringEnumWithBareString(branches) ??
    mergeNumericRanges(branches)
  );
};

/** One object for a tagged union of objects: each property once, the tag listing every value. */
const mergeTaggedObjects = (branches: ReadonlyArray<Json>): JsonObject | undefined => {
  if (branches.length < 2) return undefined;
  const objects = branches.filter(
    (branch): branch is JsonObject & { properties: JsonObject } =>
      Predicate.isObject(branch) &&
      branch.type === "object" &&
      Predicate.isObject(branch.properties),
  );
  if (objects.length !== branches.length) return undefined;
  const tag = Object.keys(objects[0]!.properties).find((key) => {
    const values = objects.map((object) => tagOf(object, key));
    return values.every((value) => value !== undefined) && new Set(values).size === values.length;
  });
  if (tag === undefined) return undefined;
  const properties: JsonObject = {
    [tag]: { type: "string", enum: objects.map((object) => tagOf(object, tag)) },
  };
  for (const object of objects) {
    for (const [name, property] of Object.entries(object.properties)) {
      if (name === tag) continue;
      const seen = properties[name];
      if (seen === undefined) properties[name] = property;
      else if (JSON.stringify(seen) !== JSON.stringify(property)) {
        const options = Predicate.isObject(seen) && isBareAnyOf(seen) ? seen.anyOf : [seen];
        if (!options.some((option) => JSON.stringify(option) === JSON.stringify(property))) {
          const next = [...options, property];
          properties[name] = simplifyAnyOf(next) ?? { anyOf: next };
        }
      }
    }
  }
  const [first = [], ...others] = objects.map((object) =>
    Array.isArray(object.required) ? object.required : [],
  );
  const requiredByAll = first.filter(
    (name) => name !== tag && others.every((required) => required.includes(name)),
  );
  return { type: "object", properties, required: [tag, ...requiredByAll] };
};

const isObjectMap = (branch: Json): branch is JsonObject =>
  Predicate.isObject(branch) &&
  branch.type === "object" &&
  (branch.properties === undefined ||
    (Predicate.isObject(branch.properties) && Object.keys(branch.properties).length === 0));

const isArrayOfObjects = (branch: Json) =>
  Predicate.isObject(branch) &&
  branch.type === "array" &&
  Predicate.isObject(branch.items) &&
  branch.items.type === "object";

/** Cursor's CallDynamicTool strips or corrupts a nested array-or-object union. Advertise the object map. */
const preferObjectMapOverItemArray = (branches: ReadonlyArray<Json>): JsonObject | undefined => {
  if (branches.length !== 2) return undefined;
  const objectMap = branches.find(isObjectMap);
  const itemArray = branches.find(isArrayOfObjects);
  return objectMap && itemArray ? objectMap : undefined;
};

const compact = (schema: Json, optional: boolean): Json => {
  if (Array.isArray(schema)) return schema.map((item) => compact(item, false));
  if (!Predicate.isObject(schema)) return schema;
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  let result: JsonObject = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "additionalProperties" && value === true) continue;
    if (SAFE_INTEGER_BOUNDS[key] === value) continue;
    if (isNonStringEnum(key, value)) continue;
    result[key] =
      key === "properties" && Predicate.isObject(value)
        ? Object.fromEntries(
            Object.entries(value).map(([name, property]) => [
              name,
              compact(property, !required.has(name)),
            ]),
          )
        : compact(value, false);
  }
  if (Array.isArray(result.anyOf)) {
    const branches = result.anyOf
      .flatMap((branch) => (isBareAnyOf(branch) ? branch.anyOf : [branch]))
      .filter((branch) => !(optional && isNullSchema(branch)) && !isJsonStringSchema(branch));
    const { anyOf: _anyOf, ...rest } = result;
    const only = simplifyAnyOf(branches);
    result = Predicate.isObject(only) ? { ...only, ...rest } : { ...rest, anyOf: branches };
  }
  return result;
};

/** Recursively sorts object keys for byte-stable JSON serialization and prompt-cache stability. */
export const canonicalizeJsonSchema = (value: Json): Json => {
  if (Array.isArray(value)) return value.map(canonicalizeJsonSchema);
  if (!Predicate.isObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalizeJsonSchema(value[key])]),
  );
};

const isEmptyStructFallback = (schema: JsonObject) =>
  Object.keys(schema).length === 1 && Predicate.isObject(schema.not) && isNullSchema(schema.not);

const normalizeRoot = (schema: Json): Json => {
  if (!Predicate.isObject(schema)) return schema;
  if (isEmptyStructFallback(schema)) {
    return { additionalProperties: false, type: "object" };
  }
  if (schema.type !== "object") return schema;
  const props = Predicate.isObject(schema.properties) ? Object.keys(schema.properties) : [];
  if (props.length === 0 && schema.additionalProperties === undefined) {
    const { properties: _properties, required: _required, ...rest } = schema;
    return { ...rest, additionalProperties: false };
  }
  return schema;
};

/**
 * Compact, canonically key-sorted input schema advertised for a tool (drops JSON noise,
 * flattens tagged unions and object-map unions, and normalizes no-arg roots).
 * Decoding still uses the full schema.
 */
export const advertisedJsonSchema = (tool: Tool.Any) =>
  canonicalizeJsonSchema(normalizeRoot(compact(Tool.getJsonSchema(tool), false))) as ReturnType<
    typeof Tool.getJsonSchema
  >;
