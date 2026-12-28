/**
 * Organization-wide storage quota for project images.
 *
 * Every project in an organization shares one storage allowance taken from the
 * plan the organization pays for, so a full organization stops uploads
 * everywhere instead of per project or per member.
 */
import { getOrganizationBillingSummary } from "./billing";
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

export async function getStorageQuota(organizationId: string): Promise<StorageQuota> {
  const summary = await getOrganizationBillingSummary(organizationId);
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

/**
 * `incomingBytes` is the file size, minus anything already counted for the same
 * image, so a retried confirmation never double-counts.
 */
export async function checkUploadQuota(
  organizationId: string,
  incomingBytes: number,
): Promise<UploadQuotaCheck> {
  const quota = await getStorageQuota(organizationId);
  const decision = evaluateUploadQuota(quota, incomingBytes);
  if (!decision.allowed) {
    return { allowed: false, status: decision.status, error: decision.error, quota };
  }
  return { allowed: true, quota };
}
