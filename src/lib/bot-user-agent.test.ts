import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isDeclaredBot } from "./bot-user-agent.ts";

const BOTS = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 (compatible; meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler))",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1 (compatible; AdsBot-Google-Mobile; +http://www.google.com/mobile/adsbot.html)",
  "AdsBot-Google (+http://www.google.com/adsbot.html)",
  "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/160.0.8195.19 Safari/537.36",
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
  "meta-externalagent/1.1",
  "Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)",
];

// Every one of these is a buyer. The in-app browsers are where the ads are.
const PEOPLE = [
  "Mozilla/5.0 (Linux; Android 14; SM-A155F Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/159.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/480.0.0.54.88;]",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 360.0.0.30.109",
  "Mozilla/5.0 (Linux; Android 13; CPH2387) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36 musical_ly_2023 BytedanceWebview/d8a21c6",
  "Mozilla/5.0 (Linux; Android 11; CUBOT NOTE 20) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (Linux; Android 9; CUBOT_X18_Plus) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
];

test("declared crawlers and automated browsers are recognised", () => {
  for (const userAgent of BOTS) assert.equal(isDeclaredBot(userAgent), true, userAgent);
});

test("shoppers are not, including in-app browsers and Cubot phones", () => {
  for (const userAgent of PEOPLE) assert.equal(isDeclaredBot(userAgent), false, userAgent);
  assert.equal(isDeclaredBot(null), false);
  assert.equal(isDeclaredBot(""), false);
});

test("/api/meta-event drops a bot before it is stored, and never a Purchase", () => {
  const route = readFileSync(new URL("../pages/api/meta-event.ts", import.meta.url), "utf8");
  const guard = route.indexOf("payload.eventName !== 'Purchase' && isDeclaredBot(");
  assert.ok(guard > 0, "the guard exists and exempts Purchase, which must resolve to a real order");
  assert.ok(guard < route.indexOf("await enqueueCapiEvent("), "the guard runs before the outbox insert");
});
