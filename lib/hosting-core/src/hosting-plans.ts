/**
 * AfuCloud Hosting plans. An active AfuCloud cloud plan includes the hosting
 * allowance of the matching tier (see `hostingPlanKeyForTierRank`); a bigger
 * hosting plan can still be bought on its own.
 *
 * Every price, quota and feature below is taken from the Cloud Hosting docs
 * (afuchat.com/developers/docs/products/cloud-hosting) so what the dashboard
 * advertises is exactly what the platform enforces:
 *
 *   Free     $0   1 site   250 MB   1 domain   100 builds/month
 *   Starter  $3   3 sites  2 GB     3 domains  300 builds/month
 *   Business $8  10 sites 10 GB    10 domains  1,000 builds/month
 *   Agency  $20  30 sites 30 GB    30 domains  3,000 builds/month
 *
 * The Worker and the API read this module, so a limit can never drift from the
 * copy shown to the customer.
 */

export type HostingPlanKey = "free" | "starter" | "business" | "agency";
export type PaidHostingPlanKey = Exclude<HostingPlanKey, "free">;

export type HostingPlan = {
  key: HostingPlanKey;
  name: string;
  description: string;
  monthlyPriceUsd: number;
  /** Hosted websites (projects) the plan may keep active. */
  projects: number;
  /** Storage for hosted project files. */
  storageBytes: number;
  /** Custom domains that can be connected under the plan. */
  customDomains: number;
  /** Build operations included each month. */
  buildsPerMonth: number;
  /** Capability bullets shown with the plan. */
  features: string[];
};

const MEGABYTE = 1024 * 1024;
const GIGABYTE = 1024 * MEGABYTE;

const GITHUB_AND_PREVIEWS = [
  "GitHub integration",
  "Preview deployments",
  "SSL/HTTPS",
  "Environment variable configuration",
];

export const HOSTING_PLANS: Record<HostingPlanKey, HostingPlan> = {
  free: {
    key: "free",
    name: "Free",
    description: "Publish a small frontend project with an AfuCloud address.",
    monthlyPriceUsd: 0,
    projects: 1,
    storageBytes: 250 * MEGABYTE,
    customDomains: 1,
    buildsPerMonth: 100,
    features: [
      "1 project",
      "250 MB storage",
      "1 custom domain",
      "Up to 100 builds per month",
      ...GITHUB_AND_PREVIEWS,
      "An AfuCloud subdomain",
      "Community support",
    ],
  },
  starter: {
    key: "starter",
    name: "Starter",
    description: "For developers and small businesses hosting a few websites.",
    monthlyPriceUsd: 3,
    projects: 3,
    storageBytes: 2 * GIGABYTE,
    customDomains: 3,
    buildsPerMonth: 300,
    features: [
      "3 projects",
      "2 GB storage",
      "Up to 3 custom domains",
      "Up to 300 builds per month",
      ...GITHUB_AND_PREVIEWS,
      "Deployment history",
    ],
  },
  business: {
    key: "business",
    name: "Business",
    description: "For growing businesses and developers managing several projects.",
    monthlyPriceUsd: 8,
    projects: 10,
    storageBytes: 10 * GIGABYTE,
    customDomains: 10,
    buildsPerMonth: 1000,
    features: [
      "10 projects",
      "10 GB storage",
      "Up to 10 custom domains",
      "Up to 1,000 builds per month",
      ...GITHUB_AND_PREVIEWS,
      "Deployment history",
      "Deployment rollback",
      "Analytics",
      "Priority support",
    ],
  },
  agency: {
    key: "agency",
    name: "Agency",
    description: "For agencies and teams managing websites for multiple clients.",
    monthlyPriceUsd: 20,
    projects: 30,
    storageBytes: 30 * GIGABYTE,
    customDomains: 30,
    buildsPerMonth: 3000,
    features: [
      "30 projects",
      "30 GB storage",
      "Up to 30 custom domains",
      "Up to 3,000 builds per month",
      ...GITHUB_AND_PREVIEWS,
      "Deployment history",
      "Deployment rollback",
      "Analytics",
      "Client project management",
      "Priority support",
    ],
  },
};

export const HOSTING_PLAN_KEYS: HostingPlanKey[] = ["free", "starter", "business", "agency"];

/** Where each hosting plan sits in the ladder Free → Starter → Business → Agency. */
const HOSTING_PLAN_RANK: Record<HostingPlanKey, number> = {
  free: 0,
  starter: 1,
  business: 2,
  agency: 3,
};

export function hostingPlanRank(value: unknown): number {
  return isPaidHostingPlanKey(value) || value === "free" ? HOSTING_PLAN_RANK[value] : 0;
}

/**
 * The hosting allowance included with an AfuChat/AfuCloud plan tier, using the
 * same rank the cloud plans use: Free keeps the free allowance, Standard gets
 * Starter, Pro gets Business and Platinum gets Agency. One active plan covers
 * the account's hosted sites as well as its API projects, so a paying account is
 * never held to the Free site allowance.
 */
export function hostingPlanKeyForTierRank(rank: number): HostingPlanKey {
  const bounded = Number.isFinite(rank) ? Math.max(0, Math.min(HOSTING_PLAN_KEYS.length - 1, Math.trunc(rank))) : 0;
  return HOSTING_PLAN_KEYS[bounded];
}

export function isPaidHostingPlanKey(value: unknown): value is PaidHostingPlanKey {
  return value === "starter" || value === "business" || value === "agency";
}

/** The plan a stored key refers to, falling back to Free for anything unknown. */
export function hostingPlanForKey(value: unknown): HostingPlan {
  return isPaidHostingPlanKey(value) || value === "free" ? HOSTING_PLANS[value] : HOSTING_PLANS.free;
}
