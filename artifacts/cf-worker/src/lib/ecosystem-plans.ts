// AfuChat's upgrade plans, mirrored into AfuCloud with the AfuCloud features
// they now include. One active AfuChat subscription covers AfuChat, Engagera AI
// and AfuCloud, so AfuCloud never asks for a second per-product subscription.
// AfuChat's plan rows stay the source of truth and are read read-only.

export type EcosystemPlanKey = "standard" | "pro" | "platinum";
export type EcosystemTier = "silver" | "gold" | "platinum";

/**
 * AfuChat premium tier included with an AfuCloud subscription. Whop sells the
 * AfuCloud plan; the matching AfuChat plan is granted alongside it so a single
 * payment covers both products.
 */
export const AFUCHAT_TIER_FOR_AFUCLOUD_PLAN: Record<"pro" | "business", EcosystemTier> = {
  pro: "gold",
  business: "platinum",
};

export type AfuchatPlanRow = {
  id: string;
  name: string;
  description: string | null;
  acoin_price: number;
  duration_days: number;
  features: string[] | null;
  tier: string | null;
};

export type AfucloudLimits = {
  projects: number;
  storageContainers: number;
  apiKeys: number;
  maxFileSizeBytes: number;
  /** Total bytes of image storage shared by every project on the account. */
  storageBytes: number;
};

const GIGABYTE = 1024 * 1024 * 1024;

/** Human-readable size used in plan copy and quota errors. */
export function formatStorageSize(bytes: number): string {
  if (bytes >= GIGABYTE) {
    const gb = bytes / GIGABYTE;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

export const ECOSYSTEM_PRODUCTS = [
  { key: "afuchat", name: "AfuChat" },
  { key: "engagera", name: "Engagera AI" },
  { key: "afucloud", name: "AfuCloud" },
] as const;

/** AfuCloud features and quotas added on top of each AfuChat plan. */
export const AFUCLOUD_TIER_ADDITIONS: Record<
  EcosystemTier,
  { planKey: EcosystemPlanKey; features: string[]; limits: AfucloudLimits }
> = {
  silver: {
    planKey: "standard",
    features: ["5 hosting projects", "25 GB storage", "10 storage containers", "25 API keys", "50 MB max file size"],
    limits: { projects: 5, storageContainers: 10, apiKeys: 25, maxFileSizeBytes: 50 * 1024 * 1024, storageBytes: 25 * GIGABYTE },
  },
  gold: {
    planKey: "pro",
    features: ["15 hosting projects", "100 GB storage", "30 storage containers", "75 API keys", "100 MB max file size"],
    limits: { projects: 15, storageContainers: 30, apiKeys: 75, maxFileSizeBytes: 100 * 1024 * 1024, storageBytes: 100 * GIGABYTE },
  },
  platinum: {
    planKey: "platinum",
    features: ["50 hosting projects", "500 GB storage", "100 storage containers", "250 API keys", "250 MB max file size"],
    limits: { projects: 50, storageContainers: 100, apiKeys: 250, maxFileSizeBytes: 250 * 1024 * 1024, storageBytes: 500 * GIGABYTE },
  },
};

export const AFUCLOUD_PLAN_LIMITS: Record<EcosystemPlanKey | "free", AfucloudLimits> = {
  free: { projects: 2, storageContainers: 2, apiKeys: 3, maxFileSizeBytes: 10 * 1024 * 1024, storageBytes: 2 * GIGABYTE },
  standard: AFUCLOUD_TIER_ADDITIONS.silver.limits,
  pro: AFUCLOUD_TIER_ADDITIONS.gold.limits,
  platinum: AFUCLOUD_TIER_ADDITIONS.platinum.limits,
};

export const AFUCLOUD_PLAN_NAMES: Record<EcosystemPlanKey | "free", string> = {
  free: "Free",
  standard: "Standard",
  pro: "Pro",
  platinum: "Platinum",
};

/**
 * Hosted sites each plan may keep active, from the Cloud Hosting docs
 * (afuchat.com/developers/docs/products/cloud-hosting): Free 1, Starter 3,
 * Business 10, Agency 30. AfuCloud's Standard, Pro and Platinum plans map to
 * Starter, Business and Agency.
 */
export const AFUCLOUD_HOSTING_SITE_LIMITS: Record<EcosystemPlanKey | "free", number> = {
  free: 1,
  standard: 3,
  pro: 10,
  platinum: 30,
};

const TIER_RANK: Record<string, number> = {
  free: 0,
  silver: 1,
  standard: 1,
  pro: 2,
  gold: 2,
  business: 3,
  platinum: 3,
};
const RANKED_KEYS = ["free", "standard", "pro", "platinum"] as const;

export function tierRank(tier: unknown): number {
  if (typeof tier !== "string") return 0;
  return TIER_RANK[tier.toLowerCase()] ?? 0;
}

export function planKeyForRank(rank: number): EcosystemPlanKey | "free" {
  const bounded = Math.max(0, Math.min(RANKED_KEYS.length - 1, rank));
  return RANKED_KEYS[bounded];
}

export function ecosystemPlan(row: AfuchatPlanRow) {
  const tier = (row.tier ?? "").toLowerCase() as EcosystemTier;
  const addition = AFUCLOUD_TIER_ADDITIONS[tier] ?? AFUCLOUD_TIER_ADDITIONS.gold;
  const afuchatFeatures = Array.isArray(row.features) ? row.features : [];
  return {
    key: addition.planKey,
    tier: row.tier,
    name: row.name,
    description: row.description ?? "",
    acoinPrice: row.acoin_price,
    durationDays: row.duration_days,
    afuchatFeatures,
    afucloudFeatures: addition.features,
    features: [...afuchatFeatures, ...addition.features],
    limits: addition.limits,
    products: ECOSYSTEM_PRODUCTS.map(product => product.key),
  };
}

/** Copy of the live AfuChat plans, used only when that read is unavailable. */
export const FALLBACK_AFUCHAT_PLANS: AfuchatPlanRow[] = [
  {
    id: "fallback-standard",
    name: "Standard",
    description: "Essential premium features for casual users",
    acoin_price: 299,
    duration_days: 30,
    tier: "silver",
    features: [
      "Verified Badge",
      "Ad-free experience",
      "Message Translation (AI)",
      "Voice to Text (AI)",
      "Smart Notifications (AI)",
      "Smart Chat Folders",
      "Temporary Chat Mode (auto-delete)",
      "Auto-Reply Mode",
      "Focus Mode",
      "Activity Status Control",
      "Auto Media Organisation",
      "Advanced Emoji Reactions",
      "Content Filter",
      "Message Reminders",
      "Message Edit History",
      "Chat to Post",
      "Pin 1 gift on profile",
      "1 red envelope claim per day",
      "Basic chat themes",
    ],
  },
  {
    id: "fallback-pro",
    name: "Pro",
    description: "Enhanced features for active creators",
    acoin_price: 599,
    duration_days: 30,
    tier: "gold",
    features: [
      "All Silver features",
      "Chat Summary (AI)",
      "AI Post Analysis",
      "Scheduled Focus Mode",
      "Link to Mini App (Beta)",
      "Keyword Alerts",
      "Chat Export (PDF, TXT, JSON)",
      "Cross-Device Sync",
      "Split Screen Mode (Web)",
      "Screen Share in Chat (Web)",
      "Group Roles System",
      "Create Stories & Groups",
      "Pin 2 gifts on profile",
      "5 red envelope claims per day",
      "Custom chat themes",
    ],
  },
  {
    id: "fallback-platinum",
    name: "Platinum",
    description: "Ultimate access with all premium features",
    acoin_price: 2500,
    duration_days: 365,
    tier: "platinum",
    features: [
      "All Gold features",
      "AfuAI Chat Assistant (enhanced)",
      "AI Chat Themes & Wallpapers",
      "Create Channels",
      "Create Red Envelopes",
      "Gift Marketplace access",
      "Unlimited red envelope claims",
      "Leaderboard privacy",
      "Priority support",
    ],
  },
];
