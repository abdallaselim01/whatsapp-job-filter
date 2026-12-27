# Configuration

All files below live in `whatsapp-job-filter/`. They are re-read while the server runs; only `HEALTH_PORT` needs a restart. An invalid settings file keeps the previous values.

| File | What it holds |
| --- | --- |
| `.env` | `GROQ_API_KEY`, `GROQ_API_KEY_2`, ... (the same pattern for `GEMINI_API_KEY`), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (comma separated for several), `TELEGRAM_DISABLED_CHAT_IDS`, `CHANNEL_INVITE_CODES`, `HEALTH_PORT`, optional `REPORT_TIMEZONE` and `REPORT_LOCALE` |
| `prompt.md` | Your criteria and the response format. Must contain `{{MESSAGE}}` exactly once |
| `ai_chain.json` | Providers and the order of models |
| `settings.json` | Every number: timeouts, retries, limits, intervals |
| `domain_terms.json` | Words and patterns of the structural filter |

## Main groups in settings.json

| Group | Controls |
| --- | --- |
| `ai` | Passes over the model chain, pauses, request timeout, quota block times, technical retries |
| `preFilter` | Minimum message length before the AI is asked |
| `telegram` | Retries, timeouts and the outgoing queue |
| `whatsapp` | Reconnect timing, catch-up of missed messages, channel resubscribe |
| `maintenance` | Database backup (`dbBackup.keep`), session backup, decisions export, log rotation, duplicate cleanup |
| `health` | Health check interval, silence limit, active hours, free disk space |
| `alerts`, `guard`, `watchdog`, `restart`, `logs` | Alert gaps, process guard, supervisor and log limits |

A missing or misspelled key is rejected with a message that names it.
