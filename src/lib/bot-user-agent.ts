/**
 * Is this request a declared crawler or an automated browser?
 *
 * Crawlers run the page's scripts, so they post `/api/meta-event` like a
 * shopper does. On cekat.shop 240 of 381 stored events (63%, read 2026-12-25)
 * were `meta-webindexer`, `AdsBot-Google`, AhrefsBot and headless Chrome, each
 * sent to Meta as a visitor.
 *
 * Only agents that say what they are are matched. A crawler with a browser's
 * user agent passes, and that is the safe direction: dropping a real buyer's
 * event costs more than keeping a bot's.
 *
 * `(?<!cu)`: Cubot is a phone brand, and its model name is in the user agent.
 */
const DECLARED_BOT =
  /(?<!cu)bot\b|crawler|spider|headlesschrome|lighthouse|facebookexternalhit|facebookcatalog|meta-(?:webindexer|external)|mediapartners-google|google-inspectiontool|googleother/i;

export function isDeclaredBot(userAgent: string | null | undefined): boolean {
  return Boolean(userAgent && DECLARED_BOT.test(userAgent));
}
