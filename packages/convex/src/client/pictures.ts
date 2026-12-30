// `POST /wake/v1/prove/picture?id=<check>` (the spec's "What Wake proves"):
// a picture's bytes, over the place key, before the proof that names it. It
// is a route since a Convex function can't take a megabyte as an argument.
import type { GenericActionCtx, GenericDataModel } from "convex/server";
import { ConvexError } from "convex/values";
import type { ComponentApi } from "../component/_generated/component.js";
import { isPicture, MAX_PICTURE } from "../component/proof.js";
import { bytesOf, json, refuse, text } from "./http.js";
import type { KeepPictureProof, ProvedCheck } from "./prove.js";

/**
 * Keeps one picture, a JPEG of at most a megabyte, and answers your own id
 * for it (a storage id will do), or null to refuse it. The proof that names
 * it comes a moment later, or never: keep which check it was for, and now and
 * then remove those no proof names, a while after their check has ended.
 */
export type KeepPicture<DataModel extends GenericDataModel> = (
  ctx: GenericActionCtx<DataModel>,
  check: Omit<ProvedCheck, "proof">,
  jpeg: Blob,
) => Promise<string | null>;

/**
 * Both halves of taking a picture, in one place: give the same object to
 * `registerRoutes`, whose route calls `store`, and to `exposeProve`, which
 * calls `keep` for the proof that names what `store` answered. With one of
 * them missing no picture is taken at all.
 */
export type PictureHooks<DataModel extends GenericDataModel = GenericDataModel> = {
  store: KeepPicture<DataModel>;
  keep: KeepPictureProof<DataModel>;
};

/** The hooks when both are there, which only TypeScript makes sure of. */
export function both<DataModel extends GenericDataModel>(
  pictures: PictureHooks<DataModel> | undefined,
): PictureHooks<DataModel> | undefined {
  return typeof pictures?.store === "function" && typeof pictures.keep === "function"
    ? pictures
    : undefined;
}

export async function handlePicture<DataModel extends GenericDataModel>(
  ctx: GenericActionCtx<DataModel>,
  req: Request,
  component: ComponentApi,
  store: KeepPicture<DataModel>,
): Promise<Response> {
  const key = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!key) return refuse(401, "unpaired", "Send the place key as a bearer token.");
  const id = text(new URL(req.url).searchParams.get("id"), 128);
  if (!id) return refuse(400, "invalid_body", "Send a JPEG, with ?id=.");
  const not = (why: string): Response => json(200, { taken: false, why });
  try {
    const before = await ctx.runQuery(component.pictures.uploadable, { key, id });
    if ("why" in before) return not(before.why);
    const jpeg = await bytesOf(req, MAX_PICTURE);
    if (!jpeg || !isPicture(jpeg)) return not("shape");
    // A megabyte takes its time, and the check can have ended while it came.
    const check = await ctx.runQuery(component.pictures.uploadable, { key, id });
    if ("why" in check) return not(check.why);
    const kept = await store(ctx, check, new Blob([jpeg], { type: "image/jpeg" }));
    return kept === null ? not("other_proof") : json(200, { picture: kept });
  } catch (error) {
    if (error instanceof ConvexError && error.data === "UNPAIRED") {
      return refuse(401, "unpaired", "No such key.");
    }
    throw error;
  }
}
