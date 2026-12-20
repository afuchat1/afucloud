/**
 * Ambient photographic backdrop for the signed-in dashboard.
 *
 * A single real landscape — an alpine meadow and tarn under a deep blue sky —
 * sits under the navigation rail and the page panels, which are translucent so
 * they read as surfaces floating above it. Its greens and blues echo the brand
 * palette. Decorative only: it is fixed, non-interactive and hidden from
 * assistive technology.
 */
export function AppBackdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
      <div
        className="absolute inset-0 bg-cover bg-center bg-no-repeat"
        style={{ backgroundImage: "url('/backdrop/afucloud-backdrop-1.jpg')" }}
      />
      {/* Theme scrim: heavier in the light theme so cream surfaces stay legible
          over the photograph, present where the eye lands first and calmer
          further down so the image never competes with the content above it. */}
      <div className="absolute inset-0 bg-gradient-to-b from-background/72 via-background/84 to-background/94 dark:from-background/55 dark:via-background/72 dark:to-background/90" />
    </div>
  );
}
