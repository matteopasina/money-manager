/** Query-parameter parsing with FastAPI/pydantic's 422 error bodies, so the
 * frontend (and the golden snapshots) see the same validation errors. */
export interface FieldError {
  type: string;
  loc: (string | number)[];
  msg: string;
  input: unknown;
  ctx?: Record<string, unknown>;
}

export class ValidationError extends Error {
  constructor(readonly errors: FieldError[]) {
    super("validation error");
  }
}

type Query = (name: string) => string | undefined;

interface IntRule {
  ge?: number;
  le?: number;
  gt?: number;
  lt?: number;
}

const INT_RE = /^\s*[-+]?\d+\s*$/;

export function parseInt_(value: string, loc: (string | number)[], rule: IntRule = {}): number {
  if (!INT_RE.test(value)) {
    throw new ValidationError([{ type: "int_parsing", loc, input: value,
      msg: "Input should be a valid integer, unable to parse string as an integer" }]);
  }
  const n = Number(value.trim());
  bounds(n, value, loc, rule);
  return n;
}

function bounds(n: number, input: unknown, loc: (string | number)[], rule: IntRule): void {
  const fail = (type: string, word: string, key: string, limit: number) => {
    throw new ValidationError([{ type, loc, input, ctx: { [key]: limit }, msg: `Input should be ${word} ${limit}` }]);
  };
  if (rule.ge !== undefined && n < rule.ge) fail("greater_than_equal", "greater than or equal to", "ge", rule.ge);
  if (rule.gt !== undefined && n <= rule.gt) fail("greater_than", "greater than", "gt", rule.gt);
  if (rule.le !== undefined && n > rule.le) fail("less_than_equal", "less than or equal to", "le", rule.le);
  if (rule.lt !== undefined && n >= rule.lt) fail("less_than", "less than", "lt", rule.lt);
}

const TRUE = new Set(["1", "on", "t", "true", "y", "yes"]);
const FALSE = new Set(["0", "off", "f", "false", "n", "no"]);

export class QueryParams {
  constructor(private readonly get: Query) {}

  int(name: string, fallback: number, rule?: IntRule): number;
  int(name: string, fallback: null, rule?: IntRule): number | null;
  int(name: string, fallback: number | null, rule: IntRule = {}): number | null {
    const raw = this.get(name);
    return raw === undefined ? fallback : parseInt_(raw, ["query", name], rule);
  }

  /** A required int (FastAPI's Query(...)). */
  requiredInt(name: string, rule: IntRule = {}): number {
    const raw = this.get(name);
    if (raw === undefined) throw new ValidationError([{ type: "missing", loc: ["query", name], msg: "Field required", input: null }]);
    return parseInt_(raw, ["query", name], rule);
  }

  /** A required str, optionally with length bounds. */
  requiredStr(name: string, minLength?: number, maxLength?: number): string {
    const raw = this.get(name);
    if (raw === undefined) throw new ValidationError([{ type: "missing", loc: ["query", name], msg: "Field required", input: null }]);
    const n = [...raw].length;
    if (minLength !== undefined && n < minLength) {
      throw new ValidationError([{ type: "string_too_short", loc: ["query", name], input: raw, ctx: { min_length: minLength },
        msg: `String should have at least ${minLength} character${minLength === 1 ? "" : "s"}` }]);
    }
    if (maxLength !== undefined && n > maxLength) {
      throw new ValidationError([{ type: "string_too_long", loc: ["query", name], input: raw, ctx: { max_length: maxLength },
        msg: `String should have at most ${maxLength} character${maxLength === 1 ? "" : "s"}` }]);
    }
    return raw;
  }

  float(name: string, fallback: number, rule: IntRule = {}): number {
    const raw = this.get(name);
    if (raw === undefined) return fallback;
    const s = raw.trim();
    const n = s !== "" && !Number.isNaN(Number(s)) ? Number(s) : null;
    if (n === null) {
      throw new ValidationError([{ type: "float_parsing", loc: ["query", name], input: raw,
        msg: "Input should be a valid number, unable to parse string as a number" }]);
    }
    bounds(n, raw, ["query", name], rule);
    return n;
  }

  bool(name: string, fallback: boolean): boolean {
    const raw = this.get(name);
    if (raw === undefined) return fallback;
    const v = raw.trim().toLowerCase();
    if (TRUE.has(v)) return true;
    if (FALSE.has(v)) return false;
    throw new ValidationError([{ type: "bool_parsing", loc: ["query", name], input: raw,
      msg: "Input should be a valid boolean, unable to interpret input" }]);
  }

  str(name: string): string | null {
    return this.get(name) ?? null;
  }
}
