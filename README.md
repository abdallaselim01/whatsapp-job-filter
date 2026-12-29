# WhatsApp Job Filter

[![CI](https://github.com/abdallaselim01/whatsapp-job-filter/actions/workflows/ci.yml/badge.svg)](https://github.com/abdallaselim01/whatsapp-job-filter/actions/workflows/ci.yml)

Watches every group and channel on a linked WhatsApp account (through [Baileys](https://github.com/WhiskeySockets/Baileys)), evaluates each message against **your own criteria** with a chain of AI models (Groq, then Gemini), and sends every matching job post to Telegram. Rejected posts are never sent. Design priority: never miss a matching post; an extra alert is better than a missed one.

> **Risk notice.** Baileys is an unofficial WhatsApp library. Using unofficial clients can get the phone number banned by WhatsApp. This project only **reads** messages and never sends any, but the risk cannot be removed. Use a number you can afford to lose, and use this software at your own risk.

It is a **template you adapt**: your criteria go in `prompt.md`, your category's vocabulary in `domain_terms.json`, your models in `ai_chain.json` and every number in `settings.json` (see [Make it yours](#make-it-yours)).

```mermaid
flowchart LR
    W[WhatsApp groups and channels] --> R[Baileys receiver]
    R --> F[Plain-code filters and dedup]
    F --> A[AI chain: Groq then Gemini]
    A --> D[(Decision log, SQLite)]
    A -- match --> T[Telegram]
    G[Watchdog task] -. health check and restart .-> R
```

## Highlights

- **Your criteria, in plain language**: `prompt.md` decides what matches; nothing about your field is hard-coded.
- **Built not to miss a post**: messages missed while offline are caught up, and a failing model hands over to the next.
- **Several providers and keys**: an ordered model chain that spreads load and skips what has run out of quota.
- **Settings without a restart**: every number is in `settings.json`; an invalid file keeps the previous values.
- **Looks after itself**: watchdog, backups, health checks, queued Telegram alerts and tested dependency updates.

## How a message flows

1. **Receive.** Live messages are processed immediately. After any disconnection, the missed ones are caught up: they are collected and processed in the order of their original message time (after 20 s of quiet, or 90 s at most).
2. **Before the AI (plain code):**
   - A message shorter than 25 characters, or a standalone link, is logged and not evaluated.
   - A duplicate (exactly the same text on the same calendar day) is not sent again; the same text on another day counts as new.
   - Regex filters exclude group promotion, admin-rules messages, job seekers, service ads and equipment rentals.
3. **The AI.** The model order lives in `ai_chain.json` and every step expands to all the keys of its provider in `.env`. Any failure moves immediately to the next tier. Load is spread across the keys of one model (least recently used first), a key whose per-minute token quota cannot fit another request is skipped before it is refused, and a tier whose quota is exhausted is skipped temporarily (per the provider's `retry-after`); a model returning 404 or a key returning 401/403 is skipped until the responsible file changes, with one Telegram alert. Skipping is a preference, not a ban: if every tier is skipped, all of them are tried. If the whole chain fails 3 times in a row, the failure is technical and you get a Telegram alert.
4. **Decision.** Every decision (even a rejection) is recorded in the decision log in the database. A message WhatsApp could not decrypt is recorded with `outcome='undecryptable'` (no AI, no alert); if it later arrives decrypted the row is marked `undecryptable_recovered` and processed normally.

All groups and channels are monitored automatically by JID (`group_registry.json`); new ones are added by themselves. Channels are selected with `CHANNEL_INVITE_CODES` in `.env`.

## Sample alert

The layout of the Telegram message the server sends (all values here are made up):

```text
🟢 New matching job opportunity/opportunities
━━━━━━━━━━━━━━━
📍 Group: Example Jobs Group
🕐 Time: <date and time of the post>
━━━━━━━━━━━━━━━

✅ Example job title: matches the configured criteria

━━━━━━━━━━━━━━━
📄 Full original message text:
(the post exactly as it was received)

🤖 Evaluated by: <provider and model>
```

## Requirements

- Node.js 22.22.2+, 24.15+ or 26+, with npm 12 or newer (`npm install -g npm@12`; tested on 22 and 26)
- A Telegram bot token (from @BotFather) and your chat ID
- At least one Groq and/or Gemini API key
- Windows is the primary target for the silent background mode (PowerShell watchdog, scheduled task). The Node server itself (`whatsapp-job-filter/src/index.js`) is plain Node.
- To start the server at boot with no window (and keep dependencies current), run once from an elevated PowerShell: `powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1`.

## Setup

```
git clone <this repository>
cd whatsapp-job-filter/whatsapp-job-filter
npm ci
copy .env.example .env                       # then fill in the keys and the Telegram values
copy prompt.example.md prompt.md             # then write your own criteria (without prompt.md the example prompt is used)
copy domain_terms.example.json domain_terms.json   # then adapt the vocabulary to your job category
node src/index.js
```

On first start a QR code is written to `logs\wa-qr.html` (it refreshes every 4 seconds): open it and scan it from WhatsApp, Settings > Linked devices. The session is kept in `session_baileys` (never commit it).

## Configuration

| File | What it holds | Reload |
| --- | --- | --- |
| `.env` | API keys (`GROQ_API_KEY`, `GROQ_API_KEY_2`, ... and the same for `GEMINI_API_KEY`), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (one or more, comma separated), `TELEGRAM_DISABLED_CHAT_IDS`, `CHANNEL_INVITE_CODES`, `HEALTH_PORT`, optional `REPORT_TIMEZONE` and `REPORT_LOCALE` | live (only `HEALTH_PORT` needs a restart) |
| `prompt.md` | Your criteria and the response format. Must contain `{{MESSAGE}}` exactly once | live |
| `ai_chain.json` | Providers and the order of models | live |
| `settings.json` | Every number: timeouts, retries, limits, intervals. A missing or misspelled key is rejected with a clear message | live |
| `domain_terms.json` | Words and patterns of the structural filter (see the example file) | live |

Keys are never written anywhere else and never printed to the log.

## Make it yours

1. Write your criteria in `prompt.md` (start from `prompt.example.md`).
2. Put your category's words and your language's patterns in `domain_terms.json` (start from the example, which is Arabic). No code change is needed: every list the structural filter matches lives in that file.
3. Choose providers and model order in `ai_chain.json`, limits and intervals in `settings.json`, time zone and date format with `REPORT_TIMEZONE` and `REPORT_LOCALE`.
4. Run `npm test`, then watch the decision export for a few days and tune the prompt.

## Running it silently on Windows

- `scripts\watchdog.ps1` is a health-driven supervisor. It starts the server if it is down, restarts it if `/health` stops answering, records every outage in `logs\outages.jsonl`, and sends a Telegram alert for outages of 3 minutes or more. Register it once with `scripts\install-autostart.ps1` (a scheduled task that starts at boot and every minute, with no window).
- WhatsApp connection state: `http://127.0.0.1:8787/status`. `/health` only says the process is alive, so a logged-out account does not cause a restart loop.
- If WhatsApp logs the device out, a Telegram reminder repeats (`alerts.logoutReminderMs`, default 12 hours). Reconnect with `scripts\relink-whatsapp.ps1` and scan the QR code.
- Manual control: `start-server.bat` and `stop-server.bat` in the project root. `scripts\stop-server.ps1 -Hold` stops the server and enters 15-minute maintenance mode.
- Health check: `http://127.0.0.1:8787/health` answers `ok` (the port is `HEALTH_PORT`). `/inflight` returns the number of messages in the middle of processing; the watchdog waits for zero before any requested restart, so a message is not lost mid-evaluation.
- Deploying code changes: `scripts\deploy.ps1 -Stage <staging folder> [-DryRun]` checks syntax, backs up, copies, runs the tests on the deployed copy, restarts (after waiting for a quiet moment), verifies health, and rolls back if anything fails. The staging folder mirrors the project root. `prompt.md`, `.env`, `domain_terms.json` and the database are outside the deployment.
- Dependencies update themselves: the scheduled task `JobFilter Deps Update` (checked daily, one update about every week) brings every package to the newest stable release that is at least 3 days old. The server is stopped through the watchdog and `node_modules` is copied to `backups\deps_*` first; the new versions stay only when `npm ls`, the syntax check and the whole test suite pass and the server comes back healthy and connected, otherwise the old copy is put back and one Telegram message is sent. `@whiskeysockets/baileys` is excluded on purpose (an upgrade can end the linked WhatsApp session and need a QR scan). Log: `logs\deps-update.log`.
- Node.js, Git and the GitHub CLI update themselves too: the weekly task `JobFilter System Tools Update` (normal rights) runs `scripts\update-system-tools.ps1`, and only the winget upgrade runs as administrator, in a second task whose fixed command reads nothing from the project folder. A Node upgrade stops the server, upgrades, starts it again and requires it to be healthy and connected and the tests to pass, otherwise one Telegram message is sent. Registered once from an elevated PowerShell: `powershell -ExecutionPolicy Bypass -File scripts\install-system-tools-task.ps1`. Until that is done the script only reports and alerts.

## Built-in maintenance and protection

- **Maintenance inside the server** (`maintenanceJobs.js`) in a catch-up style, so a laptop that was off still gets its jobs done: database backup (last 8), WhatsApp session backup zip (last 3), daily decisions export to `audit\decisions_auto_*.csv`, size-based rotation of `stats_log.jsonl`, and cleanup of old duplicate fingerprints. Any failure sends one Telegram alert.
- **Health check** every 10 minutes (`healthMonitor.js`): a Telegram alert only when a new problem appears (unsent alerts, abnormal silence, low disk space, database integrity).
- **Process guard** (`processGuard.js`): an unhandled error is logged with its full cause and alerted; the server exits so the watchdog restarts it when the error is fatal or repeats.
- **Reliable Telegram sending**: quick retries, then an on-disk queue (`telegram_outbox.json`) that is delivered when the internet returns.
- Deleting is always a move to the Recycle Bin, never a permanent delete.

## Data and privacy

Everything stays on your machine: `database.db` (tables `raw_messages`, `duplicate_hashes`, `telegram_logs`; times are UTC), `job_log.csv`, `filtered_out_messages.txt`, `stats_log.jsonl`, `group_registry.json`, the WhatsApp session, and the logs in `logs\`. The repository's `.gitignore` is an allowlist: only source files can be committed, so none of these can leak by accident. Message text is sent to the AI provider you configure.

## Audit

```
node scripts\export-decisions.js --from "YYYY-MM-DD HH:MM"
```

Times are in `REPORT_TIMEZONE` (default: the machine's time zone). The command writes `audit\decisions_*.csv` for manual review.

## Tests

```
cd whatsapp-job-filter
npm test
```

Runs every `scripts\test-*.js` (and the watchdog PowerShell tests on Windows) against in-memory databases and fake clocks, without touching real data or any provider.

## Project layout

- `whatsapp-job-filter/` the application: `src/`, `settings.json`, `ai_chain.json`, plus your local `.env`, `prompt.md`, `domain_terms.json` and data files.
- `scripts/` operations tools (watchdog, deploy, stop, install-autostart, export) and the tests.
- `start-server.bat`, `start-server.vbs`, `stop-server.bat` manual launchers.
- `logs/`, `backups/`, `audit/` are created at run time and never committed.

## License

MIT, see [LICENSE](LICENSE).
## Architecture

See [docs/architecture.md](docs/architecture.md). Guides: [setup](docs/setup.md), [configuration](docs/configuration.md), [make it yours](docs/CUSTOMIZE.md).
