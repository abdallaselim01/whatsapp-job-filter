# Architecture

```mermaid
flowchart LR
    W[WhatsApp groups via Baileys] --> F[Structural filter]
    F --> D[Duplicate check]
    D --> A[AI provider chain]
    A --> T[Telegram notification]
    A --> S[(SQLite and decision logs)]
    H[Health endpoint] --> G[Watchdog]
    G --> W
    R[Periodic report] --> T
```

- The service runs unattended; the only interactive step is scanning the WhatsApp QR code.
- The periodic report starts with the process and states the real connection state.
- The watchdog restarts the server only when it is idle.
