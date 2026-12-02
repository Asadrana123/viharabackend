/**
 * Every date, time and number this server writes is in US English, whatever the machine's own language setting.
 * Our leads, sellers and bidders are in the US: on a machine set to English (India), a reminder read
 * "3:00 pm GMT-8" instead of "3:00 PM PST" (found 2026-12-02), and $150,000 would read "$1,50,000".
 *
 * Luxon (most of our times) takes a default language here, once, before anything formats. JavaScript's own
 * toLocaleString and Intl formats cannot be set after the process starts, so each of those calls names
 * "en-US" itself; usLocale.test.js fails on one that does not.
 */
const { Settings } = require("luxon");

const US_LOCALE = "en-US";

function useUsLocale() {
  Settings.defaultLocale = US_LOCALE;
}

useUsLocale();

module.exports = { US_LOCALE, useUsLocale };
