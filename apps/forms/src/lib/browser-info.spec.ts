import { describe, expect, it } from "vitest";
import { browserInfo } from "./browser-info";

// Real user agents, trimmed only where noted.
const UA = {
  androidChrome:
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidWebView:
    "Mozilla/5.0 (Linux; Android 13; SM-A135F Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.39 Mobile Safari/537.36",
  androidFacebook:
    "Mozilla/5.0 (Linux; Android 13; SM-A135F Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.39 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/489.0.0.66.81;]",
  androidSamsung:
    "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  androidTablet:
    "Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  iphoneInstagram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101 (iPhone14,5; iOS 18_1; en_US)",
  iphoneWebView:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  ipadAsMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  windowsEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  windowsFirefox:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
};

describe("browserInfo (#4108)", () => {
  it.each([
    [
      "androidChrome",
      5,
      { device: "mobile", os: "android", browser: "chrome" },
    ],
    [
      "androidWebView",
      5,
      { device: "mobile", os: "android", browser: "android-webview" },
    ],
    [
      "androidFacebook",
      5,
      { device: "mobile", os: "android", browser: "facebook" },
    ],
    [
      "androidSamsung",
      5,
      { device: "mobile", os: "android", browser: "samsung" },
    ],
    [
      "androidTablet",
      5,
      { device: "tablet", os: "android", browser: "chrome" },
    ],
    ["iphoneSafari", 5, { device: "mobile", os: "ios", browser: "safari" }],
    ["iphoneChrome", 5, { device: "mobile", os: "ios", browser: "chrome" }],
    [
      "iphoneInstagram",
      5,
      { device: "mobile", os: "ios", browser: "instagram" },
    ],
    [
      "iphoneWebView",
      5,
      { device: "mobile", os: "ios", browser: "ios-webview" },
    ],
    ["ipadAsMac", 5, { device: "tablet", os: "ios", browser: "safari" }],
    ["ipadAsMac", 0, { device: "desktop", os: "mac", browser: "safari" }],
    ["windowsEdge", 0, { device: "desktop", os: "windows", browser: "edge" }],
    [
      "windowsFirefox",
      0,
      { device: "desktop", os: "windows", browser: "firefox" },
    ],
  ] as const)("%s (touch points %d)", (name, touch, expected) => {
    expect(browserInfo(UA[name], touch)).toEqual(expected);
  });

  it("labels an unknown user agent other, not undefined", () => {
    expect(browserInfo("", 0)).toEqual({
      device: "desktop",
      os: "other",
      browser: "other",
    });
  });
});
