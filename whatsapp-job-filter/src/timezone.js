// Time zone used for human-readable timestamps (alerts, exports, reports).
// Set REPORT_TIMEZONE in .env to an IANA name such as "Europe/Berlin"; it defaults to the machine's time zone.
// Date format of those timestamps: set REPORT_LOCALE in .env to a locale such as "en-GB"; it defaults to the machine's locale.
// The job log (job_log.csv) can use its own format: REPORT_LOG_LOCALE, defaulting to REPORT_LOCALE.
const LOCALE = process.env.REPORT_LOCALE || undefined;
module.exports = {
  TIMEZONE: process.env.REPORT_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
  LOCALE,
  LOG_LOCALE: process.env.REPORT_LOG_LOCALE || LOCALE,
};