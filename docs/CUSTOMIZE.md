# Make it yours

The code holds nothing about a particular field. Adapt these files, in this order.

1. **Criteria.** Copy `prompt.example.md` to `prompt.md` and describe what should match, in plain language. Keep `{{MESSAGE}}` exactly once and keep the response format the example asks for.
2. **Vocabulary.** Copy `domain_terms.example.json` to `domain_terms.json` and replace the words and patterns with your category's and your language's. The example is Arabic. The structural filter reads every list from this file, so no code change is needed.
3. **Models.** Order providers and models in `ai_chain.json`. Every step expands to all keys of its provider found in `.env`.
4. **Numbers.** Adjust limits and intervals in `settings.json` (see [configuration](configuration.md)).
5. **Reports.** Set `REPORT_TIMEZONE` and `REPORT_LOCALE` in `.env`.
6. **Channels.** List channels in `CHANNEL_INVITE_CODES` in `.env`. Groups are picked up automatically.

Then run `npm test`, export the decisions after a few days, and tune the prompt:

```
node scripts\export-decisions.js --from "YYYY-MM-DD HH:MM"
```

The command writes `audit\decisions_*.csv`. A missed post matters more than an extra alert, so widen the criteria when in doubt.
