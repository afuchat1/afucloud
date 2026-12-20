/**
 * Account-wide storage quota for project images.
 *
 * Every project a user owns shares one storage allowance taken from their
 * plan, so a full account stops uploads everywhere instead of per project.
 */
import { getBillingSummary } from "./billing";
import { AFUCLOUD_PLAN_LIMITS, AFUCLOUD_PLAN_NAMES } from "./ecosystem-plans";
import { evaluateUploadQuota } from "./upload-quota";

export type StorageQuota = {
  planKey: keyof typeof AFUCLOUD_PLAN_LIMITS;
  planName: string;
  limitBytes: number;
  usedBytes: number;
  remainingBytes: number;
  maxFileSizeBytes: number;
  exceeded: boolean;
};

export async function getStorageQuota(userId: string): Promise<StorageQuota> {
  const summary = await getBillingSummary(userId);
  const planKey = summary.currentTier;
  const limits = AFUCLOUD_PLAN_LIMITS[planKey];
  const usedBytes = summary.usage.storageBytes;
  return {
    planKey,
    planName: AFUCLOUD_PLAN_NAMES[planKey],
    limitBytes: limits.storageBytes,
    usedBytes,
    remainingBytes: Math.max(0, limits.storageBytes - usedBytes),
    maxFileSizeBytes: limits.maxFileSizeBytes,
    exceeded: usedBytes >= limits.storageBytes,
  };
}

export type UploadQuotaCheck =
  | { allowed: true; quota: StorageQuota }
  | { allowed: false; status: 413 | 403; error: string; quota: StorageQuota };

export async function checkUploadQuota(userId: string, incomingBytes: number): Promise<UploadQuotaCheck> {
  const quota = await getStorageQuota(userId);
  const decision = evaluateUploadQuota(quota, incomingBytes);
  if (!decision.allowed) {
    return { allowed: false, status: decision.status, error: decision.error, quota };
  }
  return { allowed: true, quota };
}
