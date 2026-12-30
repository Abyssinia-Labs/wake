/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as codes from "../codes.js";
import type * as deadlines from "../deadlines.js";
import type * as devices from "../devices.js";
import type * as ends from "../ends.js";
import type * as guards from "../guards.js";
import type * as incidents from "../incidents.js";
import type * as keys from "../keys.js";
import type * as limits from "../limits.js";
import type * as merges from "../merges.js";
import type * as migrate from "../migrate.js";
import type * as pictures from "../pictures.js";
import type * as places from "../places.js";
import type * as proof from "../proof.js";
import type * as revoke from "../revoke.js";
import type * as runs from "../runs.js";
import type * as scopes from "../scopes.js";
import type * as shape from "../shape.js";
import type * as summonses from "../summonses.js";
import type * as tell from "../tell.js";
import type * as upkeep from "../upkeep.js";
import type * as views from "../views.js";
import type * as watch from "../watch.js";
import type * as watched from "../watched.js";
import type * as wire from "../wire.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";
import { anyApi, componentsGeneric } from "convex/server";

const fullApi: ApiFromModules<{
  codes: typeof codes;
  deadlines: typeof deadlines;
  devices: typeof devices;
  ends: typeof ends;
  guards: typeof guards;
  incidents: typeof incidents;
  keys: typeof keys;
  limits: typeof limits;
  merges: typeof merges;
  migrate: typeof migrate;
  pictures: typeof pictures;
  places: typeof places;
  proof: typeof proof;
  revoke: typeof revoke;
  runs: typeof runs;
  scopes: typeof scopes;
  shape: typeof shape;
  summonses: typeof summonses;
  tell: typeof tell;
  upkeep: typeof upkeep;
  views: typeof views;
  watch: typeof watch;
  watched: typeof watched;
  wire: typeof wire;
}> = anyApi as any;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
> = anyApi as any;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
> = anyApi as any;

export const components = componentsGeneric() as unknown as {};
