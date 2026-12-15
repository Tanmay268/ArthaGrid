# AI Analyst: orchestrator and agents

Code: `src/modules/agents/`. Endpoints: `/api/v1/ai/*` (see `docs/openapi.yaml`).

## The idea in one paragraph
The **supervisor** reads a question, decides what kind of question it is (using plain keyword rules, no AI), picks the specialist **agent(s)**,
and runs their **tools** through the MCP layer. Every number comes from plain code (`src/modules/finance`). Gemini is optional: if the user
agrees, it **explains** the results in friendly language. If Gemini is off, out of free quota, or says something that does not match the data,
the answer is built from the results in plain code instead. The user always gets an answer.

## Agents
| Agent | Tools it may use | Job |
|---|---|---|
| Analytics | summary, trends, compare, ratios, transactions | "How am I doing?", "Why did spending go up?" |
| Anomaly | detect_anomalies, transactions | Unusual expenses with evidence |
| Transaction Intelligence | statements, unclassified, analyze_statement_import, categorize_transactions | Uploaded statements; suggests categories; cannot import |
| Forecasting | forecast_spending, trends | Next 1-12 months |
| Reporting | generate_financial_report, save_analysis | Reports; proposes saving (user approves) |

An agent that asks for a tool outside its list is refused and the refusal is shown in the trace.

## Two ways a request runs
1. **Recognised question** (spend, trend, compare, anomaly, forecast, report, statement, categorise): the supervisor picks the tools and arguments itself. Gemini is called **once**, only to explain. Cheap on the free quota.
2. **Unrecognised question**: Gemini chooses tools in a short loop (max 4 steps, max 8 tool calls, 60 s). Only read-only tools are offered, and `save_analysis` is never offered here.

## Safety checks
- **Consent:** Gemini is only used when the request says `aiConsent: true`.
- **What Gemini sees:** numbers, categories, dates. Descriptions, merchants and file names are removed before sending; the question text has emails/phones/ids redacted.
- **Number check:** every amount in the AI's answer must appear in the tool results (±0.5%). If not, the answer is thrown away and the plain-code answer is used. Years and small numbers (<100) are ignored.
- **Approvals:** the assistant can only *propose* saving a report. Approving is a separate, logged-in user action (`POST /ai/approvals/:id`), bound to a hash of the draft, expiring in 15 minutes, single-use.
- **Traces:** each request stores which agents and tools ran, arguments (dates/limits), timings, token counts and whether AI was used. It does not store the question or transaction text.

## Endpoints
| Method | Path | Purpose |
|---|---|---|
| GET | `/ai/status` | Is AI enabled? Quota cool-down? (no secrets) |
| POST | `/ai/chat` | `{message, conversationId?, aiConsent?}` |
| GET/DELETE | `/ai/conversations[/:id]` | History (90 days) |
| GET | `/ai/executions/:id` | The trace for one request |
| POST | `/ai/approvals/:id` | `{decision: approve|reject}` for a proposed report |
| GET/DELETE | `/ai/reports[/:id]` | Saved reports |

## Limits (env)
`AGENT_MAX_TOOL_CALLS` (8), `AGENT_MAX_LLM_STEPS` (4), `AGENT_TIMEOUT_SECONDS` (60), `AI_CHATS_PER_HOUR` (60 per user), plus the provider limits in `docs/` (`AI_RPM`, etc.).

## Forecasting (plain language)
Four simple methods guess next month from past months: average of the last 3; a weighted average favouring recent months; exponential smoothing;
and a straight-line trend. The server "replays history": for each past month it asks every method to predict it using only earlier months, and
picks the method that was closest on average. The range shown is roughly "80% of the time reality lands in here", based on those past misses.
At least 3 complete months are needed; fewer than 6 months gets an "rough guide" warning.
