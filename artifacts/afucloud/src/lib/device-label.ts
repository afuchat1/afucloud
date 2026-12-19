/** Readable "Chrome on macOS" label for a stored user-agent string. */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = typeof userAgent === "string" ? userAgent : "";
  if (!ua) return "Unknown device";

  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /OPR\/|Opera/i.test(ua)
      ? "Opera"
      : /Chrome\/|CriOS\//i.test(ua)
        ? "Chrome"
        : /Firefox\/|FxiOS\//i.test(ua)
          ? "Firefox"
          : /Safari\//i.test(ua)
            ? "Safari"
            : /curl\//i.test(ua)
              ? "curl"
              : null;

  const os = /Windows/i.test(ua)
    ? "Windows"
    : /iPhone|iPad|iPod/i.test(ua)
      ? "iOS"
      : /Android/i.test(ua)
        ? "Android"
        : /Mac OS X|Macintosh/i.test(ua)
          ? "macOS"
          : /Linux/i.test(ua)
            ? "Linux"
            : null;

  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "Unknown device";
}

/** "19 Dec 2026, 17:45" in the viewer's locale and time zone. */
export function signInTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
