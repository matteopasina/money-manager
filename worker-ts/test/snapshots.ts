/** The Python golden snapshots (backend/tests/snapshots/) and the comparison. */
import { expect } from "vitest";

const ALL = import.meta.glob("../../backend/tests/snapshots/*/*.json", { eager: true, import: "default" });

export function snapshot(group: string, name: string): any {
  const value = ALL[`../../backend/tests/snapshots/${group}/${name}.json`];
  if (value === undefined) throw new Error(`no snapshot ${group}/${name}`);
  return value;
}

/** Same values as the snapshot (JSON round-trip, so 5 and 5.0 are equal). */
export function expectSnapshot(group: string, name: string, actual: unknown) {
  expect(JSON.parse(JSON.stringify(actual))).toEqual(snapshot(group, name));
}

/** Write-flow steps: request labels compared with Python's float spelling ("9.0") dropped. */
export function expectSteps(group: string, name: string, actual: unknown) {
  const label = (v: any): any => (Array.isArray(v) ? v.map((s) => (s && typeof s.request === "string"
    ? { ...s, request: s.request.replace(/(\d)\.0(?=[,\]} ])/g, "$1") } : s)) : v);
  const expected = snapshot(group, name);
  const fix = (x: any) => (Array.isArray(x) ? label(x) : x && x.steps ? { ...x, steps: label(x.steps) } : x);
  expect(fix(JSON.parse(JSON.stringify(actual)))).toEqual(fix(expected));
}
