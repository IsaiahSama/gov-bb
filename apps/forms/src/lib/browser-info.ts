/**
 * Coarse labels for the device, OS and browser (#4108), sent on `form-start`
 * so a session that stops at a step can be told apart: a phone or a computer,
 * and an in-app browser (Facebook, Instagram, WhatsApp, an app's web view) or
 * not. Never the user agent itself, and no versions.
 */
export interface BrowserInfo {
  device: "mobile" | "tablet" | "desktop";
  os: "android" | "ios" | "windows" | "mac" | "chromeos" | "linux" | "other";
  browser:
    | "facebook"
    | "instagram"
    | "whatsapp"
    | "android-webview"
    | "ios-webview"
    | "samsung"
    | "edge"
    | "firefox"
    | "chrome"
    | "safari"
    | "other";
}

/** The first rule that matches wins, so order matters. */
const firstMatch = <T extends string>(rules: [boolean, T][], fallback: T): T =>
  rules.find(([matches]) => matches)?.[1] ?? fallback;

/**
 * `touchPoints` tells an iPad apart from a Mac: iPadOS Safari reports a
 * desktop "Macintosh" user agent.
 */
export function browserInfo(
  ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
  touchPoints: number = typeof navigator === "undefined"
    ? 0
    : navigator.maxTouchPoints,
): BrowserInfo {
  const has = (pattern: RegExp) => pattern.test(ua);
  const iosDevice = has(/iPhone|iPad|iPod/);
  const iPadAsMac = has(/Macintosh/) && touchPoints > 1;
  const android = has(/Android/);

  const os = firstMatch<BrowserInfo["os"]>(
    [
      [android, "android"],
      [iosDevice || iPadAsMac, "ios"],
      [has(/Windows/), "windows"],
      [has(/Macintosh/), "mac"],
      [has(/CrOS/), "chromeos"],
      [has(/Linux/), "linux"],
    ],
    "other",
  );

  const device = firstMatch<BrowserInfo["device"]>(
    [
      [
        has(/iPad|Tablet/) || iPadAsMac || (android && !has(/Mobile/)),
        "tablet",
      ],
      [has(/Mobi|iPhone|iPod/), "mobile"],
    ],
    "desktop",
  );

  // In-app browsers first: they also carry Chrome or Safari tokens.
  const browser = firstMatch<BrowserInfo["browser"]>(
    [
      [has(/FBAN|FBAV|FB_IAB/), "facebook"],
      [has(/Instagram/), "instagram"],
      [has(/WhatsApp/), "whatsapp"],
      [android && has(/; wv\)/), "android-webview"],
      [iosDevice && !has(/Safari\//), "ios-webview"],
      [has(/SamsungBrowser/), "samsung"],
      [has(/Edg(A|iOS)?\//), "edge"],
      [has(/Firefox\/|FxiOS/), "firefox"],
      [has(/Chrome\/|CriOS/), "chrome"],
      [has(/Safari\//), "safari"],
    ],
    "other",
  );

  return { device, os, browser };
}
