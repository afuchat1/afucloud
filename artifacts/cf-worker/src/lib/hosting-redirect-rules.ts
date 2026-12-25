/**
 * Shaping of the Cloudflare redirect rules that forward a root domain to its
 * www host. Kept free of imports so the merge rules stay easy to test: a rule
 * belonging to another site must never be dropped.
 */

export interface RedirectRule {
  action?: string;
  action_parameters?: unknown;
  expression?: string;
  description?: string;
  enabled?: boolean;
  ref?: string;
  logging?: unknown;
}

export interface RedirectRuleset {
  rules?: RedirectRule[];
}

export const REDIRECT_PHASE = "http_request_dynamic_redirect";

export function redirectRuleDescription(hostname: string): string {
  return `AfuCloud: forward ${hostname} to www.${hostname}`;
}

/** Only the fields Cloudflare accepts back, so a read rule can be written again. */
export function redirectRulePayload(rule: RedirectRule): RedirectRule {
  return {
    action: rule.action,
    action_parameters: rule.action_parameters,
    expression: rule.expression,
    description: rule.description,
    enabled: rule.enabled ?? true,
  };
}

export function apexWwwRedirectRule(hostname: string): RedirectRule {
  return {
    action: "redirect",
    action_parameters: {
      from_value: {
        status_code: 301,
        target_url: { expression: 'concat("https://www.", http.host, http.request.uri.path)' },
        preserve_query_string: true,
      },
    },
    expression: `http.host eq "${hostname}"`,
    description: redirectRuleDescription(hostname),
    enabled: true,
  };
}

export function hasApexWwwRedirect(rules: RedirectRule[], hostname: string): boolean {
  const description = redirectRuleDescription(hostname);
  return rules.some(rule => rule.description === description);
}

export function withApexWwwRedirect(rules: RedirectRule[], hostname: string): RedirectRule[] {
  const kept = rules.map(redirectRulePayload);
  if (hasApexWwwRedirect(kept, hostname)) return kept;
  return [...kept, apexWwwRedirectRule(hostname)];
}

export function withoutApexWwwRedirect(rules: RedirectRule[], hostname: string): RedirectRule[] {
  const description = redirectRuleDescription(hostname);
  return rules.filter(rule => rule.description !== description).map(redirectRulePayload);
}
