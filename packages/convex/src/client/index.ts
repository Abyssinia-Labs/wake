// What a host app imports: `Wake`, to make and settle summonses and manage
// places and devices from its own functions; `exposeApi`, which gives Wake's
// calls (wake:pending, wake:claim, ...) their public names; `exposeWatchApi`,
// the same for a device's calls; `exposeProve`, which takes a check's proof;
// `exposeMerges`, which lists the live fixes for Wake to merge; and `registerRoutes`, which mounts the
// pair, watch and forget routes. docs/spec/wake-v1.md is the protocol these
// serve.
import {
  createFunctionHandle,
  type FunctionReference,
  type FunctionVisibility,
  type GenericActionCtx,
  type GenericDataModel,
  type GenericMutationCtx,
  type GenericQueryCtx,
  mutationGeneric,
  queryGeneric,
} from "convex/server";
import { v } from "convex/values";
import type { ComponentApi } from "../component/_generated/component.js";
import { CODE_TTL_MS, hashSecret, newPairCode, normalizeCode } from "../component/keys.js";
import { type ALERT_KINDS, APP } from "../component/shape.js";
import type { EndedSummons } from "../component/views.js";

export { DEFAULT_LIMITS, type Limit, type LimitRoute } from "../component/guards.js";
export {
  type LiveFix,
  type MergeOutcome,
  mergeOutcome,
  type NotMerged,
  sameOutcome,
  settles,
} from "../component/merges.js";
export {
  type AnyProof,
  type Earlier,
  type Proof,
  type ProofSide,
  type RequestProof,
  type RequestSide,
  sameProof,
} from "../component/proof.js";
export { WEB_PUSH_HOSTS } from "../component/shape.js";
export {
  type EndedSummons,
  endedArgs,
  proofFields,
  requestProofFields,
} from "../component/views.js";
export { exposeMerges, type MergeHolder, type MergeHooks } from "./merges.js";
export { exposeProve, type KeepProof, type KeepRequestProof, type ProvedCheck } from "./prove.js";
export {
  type GuardOptions,
  handleForget,
  handlePair,
  handleWatch,
  type LimitsOption,
  registerRoutes,
  trustHeader,
} from "./routes.js";
export { exposeWatchApi, type Plan, type PlanOf, type WatchedAgent } from "./watch.js";
export type { ComponentApi };

type RunQuery = Pick<GenericQueryCtx<GenericDataModel>, "runQuery">;
type RunMutation = Pick<GenericMutationCtx<GenericDataModel>, "runQuery" | "runMutation">;
type RunAction = Pick<GenericActionCtx<GenericDataModel>, "runQuery" | "runMutation">;

export type Tool = "claude" | "codex" | "cursor";
export type AlertKind = (typeof ALERT_KINDS)[number];
export type Target = { kind: string; ref: string; url: string };

export type WakeOptions = {
  /** The app's name in wake/v1: lower case, digits and dashes (`gatherd`). */
  app: string;
  /**
   * Your mutation told of every summons that ends, whatever ends it (a
   * run's finish, `settle`, the owner's no, a deadline, a forgotten place, a
   * revoked agent), in the same transaction, with `endedArgs`. Keep your
   * own record of the summons in step with it here. It shouldn't throw: a
   * throw is logged and the end stands.
   */
  onEnded?: FunctionReference<"mutation", FunctionVisibility, EndedSummons>;
};

function checkApp(app: string): string {
  if (!APP.test(app)) throw new Error(`wake/v1 app names are ${APP}; "${app}" is not one.`);
  return app;
}

/** The discovery document, for `GET https://<domain>/.well-known/wake`. */
export function discovery(o: { convexUrl: string; httpBase: string }): {
  version: "wake/v1";
  convexUrl: string;
  httpBase: string;
} {
  return { version: "wake/v1", convexUrl: o.convexUrl, httpBase: o.httpBase };
}

/** What the agent tells its person to run. */
export function pairCommand(domain: string, code: string): string {
  return `wakectl pair ${domain} ${code}`;
}

/** What the host shows beside a watch code, as text and as a QR code, so a device takes it untyped. */
export function watchLink(domain: string, code: string): string {
  return `wake://watch?domain=${encodeURIComponent(domain)}&code=${encodeURIComponent(code)}`;
}

export class Wake {
  readonly app: string;
  private readonly onEnded: WakeOptions["onEnded"];
  constructor(
    readonly component: ComponentApi,
    options: WakeOptions,
  ) {
    this.app = checkApp(options.app);
    this.onEnded = options.onEnded;
  }

  /**
   * A pair code for the calling agent, to answer its "pair Wake" request.
   * Needs real randomness, so call it from an action or an HTTP action.
   */
  async issueCode(
    ctx: RunAction,
    o: { agent: string; agentName: string; owner: string; scope?: string; tool?: Tool },
  ): Promise<{ code: string; expiresAt: number }> {
    const code = newPairCode();
    const expiresAt = Date.now() + CODE_TTL_MS;
    await ctx.runMutation(this.component.places.storeCode, {
      ...o,
      codeHash: await hashSecret(normalizeCode(code)),
      expiresAt,
    });
    return { code, expiresAt };
  }

  /**
   * A watch code for an agent's owner, signed in to your app, to add a
   * device. Make one only in your own interface, for the owner, and only
   * where the agent's plan includes devices: nothing a run can reach may
   * make one (the spec's principle 5). Show it with `watchLink`. Needs real
   * randomness, so call it from an action.
   */
  async issueWatchCode(
    ctx: RunAction,
    o: { agent: string; agentName: string; owner: string; scope?: string; tool?: Tool },
  ): Promise<{ code: string; expiresAt: number }> {
    const code = newPairCode();
    const expiresAt = Date.now() + CODE_TTL_MS;
    await ctx.runMutation(this.component.devices.storeCode, {
      ...o,
      codeHash: await hashSecret(normalizeCode(code)),
      expiresAt,
    });
    return { code, expiresAt };
  }

  /** A person asked an agent about a subject: see the component's `summon`. */
  async summon(
    ctx: RunMutation,
    o: {
      agent: string;
      owner: string;
      askedBy: string;
      /** Who asked, as the owner's devices show an ask; "Someone" without it. */
      askerName?: string;
      scope?: string;
      subject: string;
      kind: string;
      target: Target;
      repo?: string;
      branch?: string;
      /** An incident's alone (the spec's "Incidents"): where a fix starts, or what a check reads. */
      commit?: string;
      /** A check's: the version that broke, where to replay it, and the app's tools it may call. */
      base?: string;
      staging?: string;
      tools?: string[];
      prompt: string;
    },
  ): Promise<string> {
    // Kept on the summons, so the component can tell you when it ends on its own.
    const onEnded = this.onEnded ? await createFunctionHandle(this.onEnded) : undefined;
    return await ctx.runMutation(this.component.summonses.summon, {
      ...o,
      ...(onEnded === undefined ? {} : { onEnded }),
    });
  }

  /** The owner's yes or no to a summons someone else made. Check it is the owner first. */
  async answer(ctx: RunMutation, o: { id: string; yes: boolean }): Promise<void> {
    await ctx.runMutation(this.component.summonses.answer, o);
  }

  /** End what still waits about a subject: unassigned, closed, answered. */
  async settle(
    ctx: RunMutation,
    o: {
      subject: string;
      agent?: string;
      kind?: string;
      state: "done" | "dropped";
      reason: string;
    },
  ): Promise<number> {
    return await ctx.runMutation(this.component.summonses.settle, o);
  }

  /** Each agent's latest summons about a subject, to show where it was made. */
  async forSubject(ctx: RunQuery, subject: string) {
    return await ctx.runQuery(this.component.summonses.forSubject, { subject });
  }

  /**
   * What a person's agents were asked and did, newest first, without the
   * dropped: for a runs list outside the comments. Check the caller is
   * `owner` first; `session` in each `run` is theirs alone.
   */
  async forOwner(ctx: RunQuery, o: { owner: string; scope?: string; limit?: number }) {
    return await ctx.runQuery(this.component.runs.forOwner, o);
  }

  /** An agent's paired machines. */
  async places(ctx: RunQuery, agent: string) {
    return await ctx.runQuery(this.component.places.list, { agent });
  }

  /** Forget one of an agent's machines. Check who may first. */
  async forgetPlace(ctx: RunMutation, o: { agent: string; place: string }): Promise<boolean> {
    return await ctx.runMutation(this.component.places.remove, o);
  }

  /** The devices watching an agent, for its owner to see and remove. */
  async devices(ctx: RunQuery, agent: string) {
    return await ctx.runQuery(this.component.devices.list, { agent });
  }

  /** The owner removed a device: its watch key opens nothing after. Check who may first. */
  async forgetDevice(ctx: RunMutation, o: { agent: string; device: string }): Promise<boolean> {
    return await ctx.runMutation(this.component.devices.remove, o);
  }

  /**
   * The devices to alert about an agent's summons, and how: send only while
   * the plan includes alerts, and only what the spec's `wake:push` allows.
   */
  async alertTargets(ctx: RunQuery, o: { agent: string; kind: AlertKind; summons?: string }) {
    return await ctx.runQuery(this.component.devices.alertTargets, o);
  }

  /**
   * The host deleted a tenant: one batch of what the component keeps for
   * `scope`. Call it again until `done`, from the host's deletion steps.
   */
  async deleteScope(ctx: RunMutation, scope: string): Promise<{ deleted: number; done: boolean }> {
    return await ctx.runMutation(this.component.scopes.deleteScope, { scope });
  }

  /** The host revoked an agent: its keys, codes and waiting summonses end with it. */
  async revokeAgent(ctx: RunMutation, agent: string): Promise<void> {
    await ctx.runMutation(this.component.places.revokeAgent, { agent });
  }

  /**
   * After upgrading from a release before 0.5.0, once: moves prompts off
   * old summonses and gives old rows their deadlines and deletions. It
   * finishes on its own through the scheduler, a page at a time, and
   * deletes at once what is past keeping (summonses ended over 90 days
   * ago, places and devices forgotten over 30). It runs once: true when it
   * started, or resumed one whose step died; false while it runs and once
   * it is done.
   */
  async migrate(ctx: RunMutation): Promise<boolean> {
    return await ctx.runMutation(this.component.migrate.run, {});
  }
}

/**
 * wake:pending, wake:claim, wake:started, wake:finish and wake:waiting, and
 * the three calls incidents need, for the host's `convex/wake.ts`:
 *
 *   export const {
 *     pending, claim, started, finish, waiting, incidents, claimIncident, takesIncidents,
 *   } = exposeApi(components.wake, { app: "acme" });
 *
 * They take no auth: the place key is the credential (the spec), and the
 * component checks it.
 */
export function exposeApi(component: ComponentApi, options: WakeOptions) {
  const app = checkApp(options.app);
  return {
    pending: queryGeneric({
      args: { key: v.string() },
      handler: async (ctx, args) =>
        await ctx.runQuery(component.wire.pending, { key: args.key, app }),
    }),
    claim: mutationGeneric({
      args: { key: v.string(), id: v.string() },
      handler: async (ctx, args) => await ctx.runMutation(component.wire.claim, args),
    }),
    // Leave these three out and no Wake takes an incident from your app.
    incidents: queryGeneric({
      args: { key: v.string() },
      handler: async (ctx, args) =>
        await ctx.runQuery(component.wire.incidents, { key: args.key, app }),
    }),
    claimIncident: mutationGeneric({
      args: { key: v.string(), id: v.string() },
      handler: async (ctx, args) => await ctx.runMutation(component.wire.claimIncident, args),
    }),
    takesIncidents: mutationGeneric({
      args: { key: v.string() },
      handler: async (ctx, args) => await ctx.runMutation(component.wire.takesIncidents, args),
    }),
    started: mutationGeneric({
      args: {
        key: v.string(),
        id: v.string(),
        run: v.object({
          name: v.string(),
          tool: v.union(v.literal("claude"), v.literal("codex"), v.literal("cursor")),
          session: v.optional(v.string()),
        }),
      },
      handler: async (ctx, args) => await ctx.runMutation(component.wire.started, args),
    }),
    finish: mutationGeneric({
      args: {
        key: v.string(),
        id: v.string(),
        outcome: v.union(v.literal("done"), v.literal("failed")),
        reason: v.optional(v.string()),
      },
      // The spec's answer is null; the component's says whether it ended one.
      handler: async (ctx, args) => {
        await ctx.runMutation(component.wire.finish, args);
        return null;
      },
    }),
    waiting: mutationGeneric({
      args: { key: v.string(), id: v.string(), waiting: v.boolean() },
      handler: async (ctx, args) => await ctx.runMutation(component.wire.waiting, args),
    }),
  };
}
