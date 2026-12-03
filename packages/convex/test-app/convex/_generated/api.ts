// A stand-in for `convex codegen`'s file, for the test host app.
import { componentsGeneric } from "convex/server";
import type { ComponentApi } from "../../../src/component/_generated/component.js";

export const components = componentsGeneric() as unknown as { wake: ComponentApi<"wake"> };
