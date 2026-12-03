// A stand-in for `convex codegen`'s file, for the test host app: convex-test
// finds an app's functions beside its `_generated` folder.
export {
  internalMutationGeneric as internalMutation,
  mutationGeneric as mutation,
} from "convex/server";
