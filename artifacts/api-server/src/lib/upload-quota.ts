/**
 * The storage rule behind every image upload: one allowance per account,
 * shared by all projects, plus a per-file ceiling.
 */
const GIGABYTE = 1024 * 1024 * 1024;

function formatStorageSize(bytes: number): string {
  if (bytes >= GIGABYTE) {
    const gb = bytes / GIGABYTE;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

export type UploadQuotaLimits = {
  planName: string;
  limitBytes: number;
  usedBytes: number;
  maxFileSizeBytes: number;
};

export type UploadQuotaDecision =
  | { allowed: true }
  | { allowed: false; status: 413 | 403; error: string };

/**
 * Decides a single upload. `incomingBytes` is the file size, minus anything
 * already counted for the same image (a retried confirmation must not
 * double-count).
 */
export function evaluateUploadQuota(
  limits: UploadQuotaLimits,
  incomingBytes: number,
): UploadQuotaDecision {
  const size = Number.isFinite(incomingBytes) ? Math.max(0, incomingBytes) : 0;

  if (size > limits.maxFileSizeBytes) {
    return {
      allowed: false,
      status: 413,
      error: `Your ${limits.planName} plan allows single files up to ${formatStorageSize(limits.maxFileSizeBytes)}.`,
    };
  }

  if (limits.usedBytes + size > limits.limitBytes) {
    return {
      allowed: false,
      status: 403,
      error: `Your ${limits.planName} plan includes ${formatStorageSize(limits.limitBytes)} of storage across all projects, and ${formatStorageSize(limits.usedBytes)} is already used. Delete files or upgrade your plan to upload more.`,
    };
  }

  return { allowed: true };
}
