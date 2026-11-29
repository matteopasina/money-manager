/** JSON body parsing with pydantic's 422 error bodies (loc ["body", field]).
 * A schema is a map of field → spec; only the shapes the API uses. */
import { type FieldError, ValidationError } from "./validation";

type Kind = "str" | "int" | "float" | "bool";

export interface FieldSpec {
  kind: Kind;
  /** Absent → required. `null` allowed only when `nullable`. */
  default?: unknown;
  nullable?: boolean;
  strip?: boolean;
  minLength?: number;
  choices?: readonly string[];
  /** A field_validator: return the value, or throw Error(message) → "Value error, message". */
  check?: (v: never) => unknown;
}

export type Schema = Record<string, FieldSpec>;

const MESSAGES: Record<Kind, [string, string]> = {
  str: ["string_type", "Input should be a valid string"],
  int: ["int_type", "Input should be a valid integer"],
  float: ["float_type", "Input should be a valid number"],
  bool: ["bool_type", "Input should be a valid boolean"],
};

function coerce(spec: FieldSpec, v: unknown, loc: (string | number)[], errors: FieldError[]): unknown {
  if (v === null) {
    if (spec.nullable) return null;
    const [type, msg] = MESSAGES[spec.kind];
    errors.push({ type, loc, msg, input: v });
    return undefined;
  }
  const bad = (type: string, msg: string) => {
    errors.push({ type, loc, msg, input: v });
    return undefined;
  };
  let out: unknown = v;
  switch (spec.kind) {
    case "str":
      if (typeof v !== "string") return bad(...MESSAGES.str);
      out = spec.strip ? v.trim() : v;
      if (spec.minLength !== undefined && (out as string).length < spec.minLength) {
        errors.push({ type: "string_too_short", loc, input: v, ctx: { min_length: spec.minLength },
          msg: `String should have at least ${spec.minLength} character${spec.minLength === 1 ? "" : "s"}` });
        return undefined;
      }
      if (spec.choices && !spec.choices.includes(out as string)) {
        const list = spec.choices.map((c) => `'${c}'`);
        const expected = list.length > 1 ? `${list.slice(0, -1).join(", ")} or ${list.at(-1)}` : list[0];
        errors.push({ type: "literal_error", loc, input: v, ctx: { expected }, msg: `Input should be ${expected}` });
        return undefined;
      }
      break;
    case "int":
      if (typeof v === "boolean" || typeof v !== "number") {
        if (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(v)) { out = Number(v); break; }
        return typeof v === "string"
          ? bad("int_parsing", "Input should be a valid integer, unable to parse string as an integer")
          : bad(...MESSAGES.int);
      }
      if (!Number.isInteger(v)) return bad("int_from_float", "Input should be a valid integer, got a number with a fractional part");
      break;
    case "float":
      if (typeof v === "boolean" || typeof v !== "number") {
        if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) { out = Number(v); break; }
        return typeof v === "string"
          ? bad("float_parsing", "Input should be a valid number, unable to parse string as a number")
          : bad(...MESSAGES.float);
      }
      break;
    case "bool":
      if (typeof v !== "boolean") {
        if (v === 0 || v === 1) { out = v === 1; break; }
        return bad(...MESSAGES.bool);
      }
      break;
  }
  if (spec.check) {
    try {
      out = spec.check(out as never);
    } catch (err) {
      errors.push({ type: "value_error", loc, input: v, ctx: { error: {} }, msg: `Value error, ${(err as Error).message}` });
      return undefined;
    }
  }
  return out;
}

/** Validate one object against a schema; `prefix` is the loc before the field name. */
function validateObject<T>(schema: Schema, data: unknown, prefix: (string | number)[], errors: FieldError[]): T {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    errors.push({ type: "model_attributes_type", loc: prefix, input: data,
      msg: "Input should be a valid dictionary or object to extract fields from" });
    return {} as T;
  }
  const out: Record<string, unknown> = {};
  const record = data as Record<string, unknown>;
  for (const [name, spec] of Object.entries(schema)) {
    if (!(name in record)) {
      if ("default" in spec) out[name] = spec.default;
      else errors.push({ type: "missing", loc: [...prefix, name], msg: "Field required", input: data });
      continue;
    }
    out[name] = coerce(spec, record[name], [...prefix, name], errors);
  }
  return out as T;
}

async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text) throw new ValidationError([{ type: "missing", loc: ["body"], msg: "Field required", input: null }]);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ValidationError([{ type: "json_invalid", loc: ["body", 0], msg: "JSON decode error", input: {},
      ctx: { error: (err as Error).message } }]);
  }
}

/** The fields the client actually sent (pydantic's model_fields_set). */
export interface Parsed<T> {
  value: T;
  sent: Set<string>;
}

export async function body<T>(req: Request, schema: Schema): Promise<Parsed<T>> {
  const data = await readJson(req);
  const errors: FieldError[] = [];
  const value = validateObject<T>(schema, data, ["body"], errors);
  if (errors.length) throw new ValidationError(errors);
  return { value, sent: new Set(Object.keys(data as object).filter((k) => k in schema)) };
}

export async function bodyList<T>(req: Request, schema: Schema): Promise<T[]> {
  const data = await readJson(req);
  if (!Array.isArray(data)) {
    throw new ValidationError([{ type: "list_type", loc: ["body"], msg: "Input should be a valid list", input: data }]);
  }
  const errors: FieldError[] = [];
  const out = data.map((item, i) => validateObject<T>(schema, item, ["body", i], errors));
  if (errors.length) throw new ValidationError(errors);
  return out;
}
