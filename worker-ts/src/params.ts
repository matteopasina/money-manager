import type { Context } from "hono";
import { parseInt_, QueryParams } from "./validation";

export const query = (ctx: Context): QueryParams => new QueryParams((name) => ctx.req.query(name));

/** An int path parameter, with FastAPI's 422 when it isn't one. */
export const pathInt = (ctx: Context, name: string): number => parseInt_(ctx.req.param(name) ?? "", ["path", name]);
