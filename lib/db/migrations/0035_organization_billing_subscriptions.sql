-- A plan pays for an organization, not for one account. The account that
-- checked out stays recorded as the payer (Whop attribution and the AfuChat
-- premium it grants), while the subscription itself is keyed by organization.
ALTER TABLE afucloud.billing_subscriptions
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;

-- Existing subscriptions belong to the organization their payer created,
-- falling back to the first organization they joined.
UPDATE afucloud.billing_subscriptions b
SET organization_id = o.id
FROM (
  SELECT DISTINCT ON (created_by) id, created_by
  FROM afucloud.organizations
  ORDER BY created_by, created_at
) o
WHERE o.created_by = b.user_id AND b.organization_id IS NULL;

UPDATE afucloud.billing_subscriptions b
SET organization_id = m.organization_id
FROM (
  SELECT DISTINCT ON (user_id) user_id, organization_id
  FROM afucloud.organization_members
  ORDER BY user_id, created_at
) m
WHERE m.user_id = b.user_id AND b.organization_id IS NULL;

-- One plan per organization; one person may pay for several organizations.
DROP INDEX IF EXISTS afucloud.billing_subscriptions_user_unique;
ALTER TABLE afucloud.billing_subscriptions
  DROP CONSTRAINT IF EXISTS billing_subscriptions_user_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS billing_subscriptions_organization_unique
  ON afucloud.billing_subscriptions (organization_id);
