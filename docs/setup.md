# Setup

## Requirements

- Node.js 22.22.2+, 24.15+ or 26+, with npm 12 or newer.
- A Telegram bot token (from @BotFather) and your chat ID.
- At least one Groq or Gemini API key.
- Windows for the silent background mode. The Node server itself is plain Node.

## Install and first run

```
git clone <this repository>
cd whatsapp-job-filter/whatsapp-job-filter
npm ci
copy .env.example .env
copy prompt.example.md prompt.md
copy domain_terms.example.json domain_terms.json
node src/index.js
```

Fill in `.env` before the last step. A QR code is written to `logs\wa-qr.html`: open it and scan it from WhatsApp, Settings > Linked devices. The session is kept in `session_baileys`; never commit it.

## Run at boot (Windows)

From an elevated PowerShell in the project root:

```
powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
```

## Check that it works

- `http://127.0.0.1:8787/health` answers `ok` while the process is alive.
- `http://127.0.0.1:8787/status` shows the WhatsApp connection state.
- `npm test` runs the test suite without touching real data or any provider.

The port is `HEALTH_PORT` in `.env`. If WhatsApp logs the device out, run `scripts\relink-whatsapp.ps1` and scan the QR code.
