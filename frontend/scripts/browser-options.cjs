/* Shared browser settings for the UI tests.
 * PW_CHANNEL: browser channel ('chrome' by default = the installed Google Chrome; set it empty to use Playwright's Chromium).
 * PLAYWRIGHT_MODULE: optional path to a Playwright install. */
function playwright() {
  return require(process.env.PLAYWRIGHT_MODULE || 'playwright');
}
function launchOptions() {
  const channel = process.env.PW_CHANNEL === undefined ? 'chrome' : process.env.PW_CHANNEL;
  return channel ? { channel, headless: true } : { headless: true };
}
module.exports = { playwright, launchOptions };
