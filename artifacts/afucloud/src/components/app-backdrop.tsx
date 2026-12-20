/**
 * Ambient photographic backdrop for the signed-in dashboard.
 *
 * A single quiet image sits under the navigation rail and the page panels, which
 * are translucent so they read as surfaces floating above it. Decorative only:
 * it is fixed, non-interactive and hidden from assistive technology.
 */
export function AppBackdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
      <div
        className="absolute inset-0 bg-cover bg-center bg-no-repeat"
        style={{ backgroundImage: "url('/backdrop/afucloud-backdrop-1.jpg')" }}
      />
      {/* Theme scrim: present where the eye lands first, calmer further down so
          the photograph never competes with the content panels above it. */}
      <div className="absolute inset-0 bg-gradient-to-b from-background/55 via-background/72 to-background/90" />
    </div>
  );
}
