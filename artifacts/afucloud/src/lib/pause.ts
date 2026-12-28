/**
 * Why a paused project is paused, in the words the dashboard shows. Pausing is
 * always the plan's or the owner's decision, and every screen that shows a
 * paused project explains the same reason.
 */
export const PROJECT_PAUSE_LABELS: Record<string, string> = {
  plan_expired: 'your paid plan ended',
  plan_limit: "over your plan's active projects",
  usage_limit: 'your storage is over its limit',
  manual: 'paused by you',
};

export function projectPauseLabel(reason?: string | null): string {
  return PROJECT_PAUSE_LABELS[reason ?? ''] ?? 'paused';
}
