/** JSON body parsing with pydantic's 422 error bodies (loc ["body", field]).
 * A schema is a map of field → spec; only the shapes the API uses. */
import { type FieldError, ValidationError } from "./validation";

type Kind = "str" | "int" | "float" | "bool" | "list" | "any";

export interface FieldSpec {
  kind: Kind;
  /** Absent → required. */
  default?: unknown;
  nullable?: boolean;
  strip?: boolean;
  minLength?: number;
  maxLength?: number;
  choices?: readonly string[];
  gt?: number;
  ge?: number;
  lt?: number;
  le?: number;
  finite?: boolean;
  /** For lists: the item spec. */
  items?: FieldSpec;
  /** A field_validator: return the value, or throw Error(message) → "Value error, message". */
  check?: (v: never) => unknown;
}

export type Schema = Record<string, FieldSpec>;
type Loc = (string | number)[];

const MESSAGES: Record<string, [string, string]> = {
  str: ["string_type", "Input should be a valid string"],
  int: ["int_type", "Input should be a valid integer"],
  float: ["float_type", "Input should be a valid number"],
  bool: ["bool_type", "Input should be a valid boolean"],
  list: ["list_type", "Input should be a valid list"],
};
const TRUE = new Set(["1", "on", "t", "true", "y", "yes"]);
const FALSE = new Set(["0", "off", "f", "false", "n", "no"]);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function bounds(spec: FieldSpec, n: number, loc: Loc, input: unknown, errors: FieldError[]): boolean {
  const fail = (type: string, words: string, key: string, limit: number) => {
    errors.push({ type, loc, input, ctx: { [key]: limit }, msg: `Input should be ${words} ${limit}` });
    return false;
  };
  if (spec.gt !== undefined && !(n > spec.gt)) return fail("greater_than", "greater than", "gt", spec.gt);
  if (spec.ge !== undefined && !(n >= spec.ge)) return fail("greater_than_equal", "greater than or equal to", "ge", spec.ge);
  if (spec.lt !== undefined && !(n < spec.lt)) return fail("less_than", "less than", "lt", spec.lt);
  if (spec.le !== undefined && !(n <= spec.le)) return fail("less_than_equal", "less than or equal to", "le", spec.le);
  return true;
}

function coerce(spec: FieldSpec, v: unknown, loc: Loc, errors: FieldError[]): unknown {
  const bad = (type: string, msg: string) => {
    errors.push({ type, loc, msg, input: v });
    return undefined;
  };
  if (v === null) return spec.nullable || spec.kind === "any" ? null : bad(...MESSAGES[spec.kind]);
  let out: unknown = v;
  switch (spec.kind) {
    case "any":
      break;
    case "str":
      if (typeof v !== "string") return bad(...MESSAGES.str);
      out = spec.strip ? v.trim() : v;
      if (spec.minLength !== undefined && [...(out as string)].length < spec.minLength) {
        errors.push({ type: "string_too_short", loc, input: v, ctx: { min_length: spec.minLength },
          msg: `String should have at least ${plural(spec.minLength, "character")}` });
        return undefined;
      }
      if (spec.maxLength !== undefined && [...(out as string)].length > spec.maxLength) {
        errors.push({ type: "string_too_long", loc, input: v, ctx: { max_length: spec.maxLength },
          msg: `String should have at most ${plural(spec.maxLength, "character")}` });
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
      if (typeof v === "boolean" || (typeof v !== "number" && typeof v !== "string")) return bad(...MESSAGES.int);
      if (typeof v === "string") {
        if (!/^\s*[-+]?\d+\s*$/.test(v)) return bad("int_parsing", "Input should be a valid integer, unable to parse string as an integer");
        out = Number(v);
      } else if (!Number.isInteger(v)) return bad("int_from_float", "Input should be a valid integer, got a number with a fractional part");
      if (!bounds(spec, out as number, loc, v, errors)) return undefined;
      break;
    case "float":
      if (typeof v === "boolean" || (typeof v !== "number" && typeof v !== "string")) return bad(...MESSAGES.float);
      if (typeof v === "string") {
        const s = v.trim().toLowerCase();
        const n = /^[-+]?(inf|infinity)$/.test(s) ? (s.startsWith("-") ? -Infinity : Infinity) : /^[-+]?nan$/.test(s) ? NaN
          : s !== "" && !Number.isNaN(Number(s)) ? Number(s) : null;
        if (n === null) return bad("float_parsing", "Input should be a valid number, unable to parse string as a number");
        out = n;
      }
      if (spec.finite && !Number.isFinite(out as number)) return bad("finite_number", "Input should be a finite number");
      if (!bounds(spec, out as number, loc, v, errors)) return undefined;
      break;
    case "bool":
      if (typeof v === "boolean") break;
      if (v === 0 || v === 1) out = v === 1;
      else if (typeof v === "string" && (TRUE.has(v.toLowerCase()) || FALSE.has(v.toLowerCase()))) out = TRUE.has(v.toLowerCase());
      else return typeof v === "string" ? bad("bool_parsing", "Input should be a valid boolean, unable to interpret input") : bad(...MESSAGES.bool);
      break;
    case "list": {
      if (!Array.isArray(v)) return bad(...MESSAGES.list);
      const before = errors.length;
      const items = spec.items ? v.map((x, i) => coerce(spec.items!, x, [...loc, i], errors)) : [...v];
      if (errors.length > before) return undefined;
      if (spec.minLength !== undefined && items.length < spec.minLength) {
        errors.push({ type: "too_short", loc, input: v, msg: `List should have at least ${plural(spec.minLength, "item")} after validation, not ${items.length}`,
          ctx: { field_type: "List", min_length: spec.minLength, actual_length: items.length } });
        return undefined;
      }
      if (spec.maxLength !== undefined && items.length > spec.maxLength) {
        errors.push({ type: "too_long", loc, input: v, msg: `List should have at most ${plural(spec.maxLength, "item")} after validation, not ${items.length}`,
          ctx: { field_type: "List", max_length: spec.maxLength, actual_length: items.length } });
        return undefined;
      }
      out = items;
      break;
    }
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

function validateObject<T>(schema: Schema, data: unknown, prefix: Loc, errors: FieldError[]): T {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    errors.push({ type: "model_attributes_type", loc: prefix, input: data, msg: "Input should be a valid dictionary or object to extract fields from" });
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
    throw new ValidationError([{ type: "json_invalid", loc: ["body", 0], msg: "JSON decode error", input: {}, ctx: { error: (err as Error).message } }]);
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
  if (!Array.isArray(data)) throw new ValidationError([{ type: "list_type", loc: ["body"], msg: "Input should be a valid list", input: data }]);
  const errors: FieldError[] = [];
  const out = data.map((item, i) => validateObject<T>(schema, item, ["body", i], errors));
  if (errors.length) throw new ValidationError(errors);
  return out;
}
