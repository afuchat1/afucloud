import { Router, type IRouter, type NextFunction, type Response } from "express";
import {
  CreateBillingCheckoutBody,
  CreateBillingCheckoutResponse,
  GetBillingSummaryResponse,
  SyncBillingSubscriptionResponse,
} from "@workspace/api-zod";
import { BillingError, createSubscriptionCheckout, getOrganizationBillingSummary } from "../lib/billing";
import { createHostingCheckout, getHostingSummary } from "../lib/hosting-billing";
import { isPaidHostingPlanKey } from "@workspace/hosting-core";
import {
  hasOrganizationPermission,
  requireAccountAuth,
  requireAuth,
  type AuthRequest,
} from "../middlewares/requireAuth";

const router: IRouter = Router();

router.use("/v1/billing", requireAuth, requireAccountAuth);

function handleBillingError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof BillingError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  next(error);
}

// The plan belongs to the organization that pays for it, and its usage is
// everything inside that organization — not just what one member created.
router.get("/v1/billing", async (req, res, next): Promise<void> => {
  try {
    const summary = await getOrganizationBillingSummary((req as AuthRequest).organizationId!);
    res.json(GetBillingSummaryResponse.parse(summary));
  } catch (error) {
    handleBillingError(error, res, next);
  }
});

router.post("/v1/billing/sync", async (req, res, next): Promise<void> => {
  try {
    const summary = await getOrganizationBillingSummary((req as AuthRequest).organizationId!);
    res.json(SyncBillingSubscriptionResponse.parse(summary));
  } catch (error) {
    handleBillingError(error, res, next);
  }
});

// ── AfuCloud Hosting, sold separately from the cloud plans ──────────────────
router.get("/v1/billing/hosting", async (req, res, next): Promise<void> => {
  try {
    res.json(await getHostingSummary(process.env, (req as AuthRequest).userId!));
  } catch (error) {
    handleBillingError(error, res, next);
  }
});

router.post("/v1/billing/hosting/sync", async (req, res, next): Promise<void> => {
  try {
    res.json(await getHostingSummary(process.env, (req as AuthRequest).userId!));
  } catch (error) {
    handleBillingError(error, res, next);
  }
});

router.post("/v1/billing/hosting/checkout", async (req, res, next): Promise<void> => {
  const planKey = (req.body as { planKey?: unknown })?.planKey;
  if (!isPaidHostingPlanKey(planKey)) {
    res.status(400).json({ error: "Choose a valid hosting plan." });
    return;
  }

  try {
    const checkout = await createHostingCheckout(process.env, (req as AuthRequest).userId!, planKey);
    res.status(201).json(checkout);
  } catch (error) {
    handleBillingError(error, res, next);
  }
});

router.post("/v1/billing/checkout", async (req, res, next): Promise<void> => {
  const parsed = CreateBillingCheckoutBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // The plan belongs to the organization, so the checkout spends its money:
  // only a member the organization granted billing may start one.
  if (!hasOrganizationPermission(req as AuthRequest, "organization.billing")) {
    res.status(403).json({ error: "Your organization has not granted you billing access." });
    return;
  }

  try {
    const checkout = await createSubscriptionCheckout(
      (req as AuthRequest).organizationId!,
      (req as AuthRequest).userId!,
      parsed.data.planKey,
    );
    res.status(201).json(CreateBillingCheckoutResponse.parse(checkout));
  } catch (error) {
    handleBillingError(error, res, next);
  }
});

export default router;
