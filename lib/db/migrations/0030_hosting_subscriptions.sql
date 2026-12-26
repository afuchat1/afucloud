-- AfuCloud Hosting plans are sold separately from the AfuCloud cloud plans, so
-- they get their own subscription row per account: a customer can hold a cloud
-- plan, a hosting plan, or both. Safe to run repeatedly against an existing
-- Supabase database.
CREATE TABLE IF NOT EXISTS afucloud.hosting_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending_payment',
  whop_product_id text,
  whop_plan_id text,
  whop_checkout_configuration_id text,
  whop_membership_id text,
  whop_payment_id text,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  manage_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hosting_subscriptions_user_unique UNIQUE (user_id)
);
