---
name: AfuCloud subscription tiers
description: One AfuChat subscription covers AfuChat, Engagera AI and AfuCloud; AfuCloud adds its own features and quotas to each AfuChat plan.
---

AfuCloud does not sell a separate subscription. The AfuChat upgrade plans are the
single subscription for every Afu product, and AfuCloud mirrors them read-only from
`public.subscription_plans` / `public.user_subscriptions` in the afuchat Supabase
project (never written to). `lib/ecosystem-plans.ts` (one copy in the Worker, one in
the Express API) adds AfuCloud features and quotas to each AfuChat tier:

| AfuChat plan | Tier | ACoins | Term | Projects | Storage containers | API keys | Maximum file |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: |
| Standard | silver | 299 | 30 days | 5 | 10 | 25 | 50 MB |
| Pro | gold | 599 | 30 days | 15 | 30 | 75 | 100 MB |
| Platinum | platinum | 2500 | 365 days | 50 | 100 | 250 | 250 MB |
| Free (no plan) | — | 0 | — | 2 | 2 | 3 | 10 MB |

Legacy Whop subscriptions (Pro $12/month, Business $39/month) stay honoured for
existing subscribers: entitlement is the higher of the Whop tier (pro → gold rank,
business → platinum rank) and the active AfuChat plan, so one AfuChat plan never
lowers an AfuCloud subscription. Whop checkout remains in the API for those
subscribers but is no longer offered in the dashboard or on the landing page.

**Why:** Users wanted one active subscription across products instead of paying per
product. Reading AfuChat's plans keeps the copy identical without changing the
afuchat schema, and the read-only join means Engagera AI can adopt the same model.

**How to apply:** When AfuChat changes a plan, the copy and prices follow
automatically; update `lib/ecosystem-plans.ts` only for AfuCloud's added features
or quotas, then review the Settings subscription card and the landing pricing
section together.
