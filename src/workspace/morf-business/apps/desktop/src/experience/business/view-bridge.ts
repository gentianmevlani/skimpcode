/**
 * The desktop's view fetcher for @wholestack/widgets. Views are read through a
 * main-process bridge (`window.wholestackViews`), never by the renderer
 * talking to the database. When the bridge is not exposed, every widget shows
 * that as its error — no sample figures stand in for real ones.
 */
import type { ViewResult } from "@wholestack/contracts";
import { assertViewResult, type ViewFetcher } from "../../../../../packages/widgets/src/index.js";
import type { AnswerChoiceAsk, CatalogChoiceAsk, ViewsContext, WidgetRequestAsk, WriteAnswer, WriteAsk } from "../../../shared/views-api";
import type { ThinkAsk, ThinkReply } from "../../../shared/business-think";
import type { ExtrasPlanAnswer, ExtrasPlanRequest } from "../../../shared/extras-agent";
import type { JobsPlanAnswer, JobsPlanRequest } from "../../../shared/jobs-agent";
import type { InventoryPlanAnswer, InventoryPlanRequest } from "../../../shared/inventory-agent";

/** Tests and older hosts may expose only `query`; optional operations fail visibly when absent. */
export interface ViewsBridge {
  query(viewId: string, params: Record<string, unknown>, projectId?: string | null): Promise<ViewResult | { ok: false; error: string }>;
  context?(projectId?: string | null): Promise<ViewsContext>;
  chooseFromCatalog?(ask: CatalogChoiceAsk): Promise<unknown>;
  chooseAnswer?(ask: AnswerChoiceAsk): Promise<unknown>;
  think?(ask: ThinkAsk): Promise<ThinkReply>;
  requestWidget?(ask: WidgetRequestAsk, projectId?: string | null): Promise<{ ok: boolean; error?: string }>;
  authorizeWrite?(ask: WriteAsk, tenantId: string): Promise<WriteAnswer>;
  planExtras?(ask: ExtrasPlanRequest): Promise<ExtrasPlanAnswer>;
  planJobs?(ask: JobsPlanRequest): Promise<JobsPlanAnswer>;
  planInventory?(ask: InventoryPlanRequest): Promise<InventoryPlanAnswer>;
}

declare global {
  interface Window {
    wholestackViews?: ViewsBridge;
  }
}

export const VIEWS_BRIDGE_MISSING = "Views are not connected in this build of SkimpCode yet.";

export const currentViewsBridge = (): ViewsBridge | undefined => (typeof window === "undefined" ? undefined : window.wholestackViews);

/** `projectId`: whose app main reads (absent: main has no project and answers "not connected"). */
export function createBridgeViewFetcher(
  bridge: () => ViewsBridge | undefined = currentViewsBridge,
  projectId?: string | null,
): ViewFetcher {
  return async ({ viewId, params }) => {
    const b = bridge();
    if (!b) throw new Error(VIEWS_BRIDGE_MISSING);
    const answer = projectId ? await b.query(viewId, params, projectId) : await b.query(viewId, params);
    if (answer && typeof answer === "object" && "ok" in answer && answer.ok === false) {
      throw new Error(answer.error || "View request failed");
    }
    return assertViewResult(answer, viewId);
  };
}
