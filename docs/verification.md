# Final verification (ArthaGrid 2.0)

What was checked, how, and what was **not** checked.

## Automated
- `npm test`: **25 suites, 238 tests, all passing** (the original 102 tests still pass unchanged apart from one budgets test rewritten for per-user budgets).
- Frontend: `tsc --noEmit` clean, `vite build` succeeds.
- The app loads (`require('./src/app')`) and the stdio server refuses to start without a token.

## Spec checklist
| Requirement | Status |
|---|---|
| ₹0, Gemini free tier only, model from `GEMINI_MODEL`, no billing | Done |
| Provider abstraction, rate guard, backoff, quota cool-down, fallback | Done, tested with fakes |
| MCP server: stdio + Streamable HTTP + in-memory, tools, resources, prompts | Done (13 tools, 7 resources, 7 prompts) |
| PDF / CSV / XLSX statements, deleted after reading | Done (fixtures are synthetic) |
| Categorise, recurring, transfers, refunds, balance reconciliation | Done |
| Exact / overlap / probable duplicates, idempotent import | Done |
| Explicit, bound, expiring, single-use approval | Done (statements and reports) |
| Per-user isolation, role-gated tools, demo/live separation | Done, tested |
| Orchestrator + 5 specialist agents + execution trace | Done |
| Anomaly (z-score + IQR), forecasting (4 methods), reports | Done |
| React UI: statements, review, import dialog, AI Analyst, trace, reports, approval | Built and type-checked |
| Prometheus metrics for agents / MCP / Gemini / statements | Done |
| Docs: challenges, trade-offs, workflows, diagrams, MCP, agents, security | Done |

## NOT verified (please try these yourself)
1. **Live Gemini**: no API key was available. Run `npm run ai:check` with `GEMINI_API_KEY` and `GEMINI_MODEL`. The JSON-schema subset Gemini accepts and the real function-calling loop are only tested against fakes.
2. **Browser behaviour**: the new screens compile and the APIs they use are tested, but they were not clicked through in a browser.
3. **Real bank statements**: only synthetic fixtures were used. Banks format PDFs differently; the fallback strategy marks rows "needs review" rather than guessing.
4. **OCR** (scanned PDFs) is optional, off by default and untested beyond detecting that a PDF looks scanned.
5. **Multi-instance deployment**: the in-process job queue and Gemini rate guard are per process. One free-tier instance is assumed.
6. **Claude Desktop / other MCP clients** were not run against the stdio server; the protocol is exercised through the SDK's own client.

## Dependency audit
`npm audit --omit=dev` reports 19 issues (3 critical, 6 high), mostly in packages that were already in the project (`mongoose`/`mongodb`, `joi`, `body-parser`, `cross-spawn`, `express-rate-limit`'s `ip-address`).
`exceljs` (added for XLSX statements) brings `unzipper` with a high advisory; npm's suggested fix is a major *downgrade*, so it was **not** applied blindly.
Mitigations in place: uploads are size/row/page limited, parsed in a resource-capped worker, and rejected if they look like macro-enabled or archive files.
Recommended follow-up: run `npm audit fix` on a branch and re-run the tests.
