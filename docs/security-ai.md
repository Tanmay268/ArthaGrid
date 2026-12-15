# Security model for the AI features

Plain-language summary of how the AI and statement features are kept safe. Tests: `tests/ai.security.test.js`, `tests/mcp.test.js`, `tests/isolation.test.js`, `tests/statements.import.test.js`.

## What the AI can never do
| Risk | How it is prevented |
|---|---|
| Invent or change an amount | All figures come from `src/modules/finance`. AI answers are checked: any amount not in the results discards the AI answer |
| Look at another user's data | No tool takes a user id. The user comes from the login token. Every query is owner-scoped. Tested across users, admins and the demo/live split |
| Import or edit transactions | No MCP tool writes to the ledger. Importing exists only behind the user's own login and a two-step approval |
| Approve its own work | Approvals are created and consumed only by routes behind login. They are bound to a hash of the exact content, expire in 15 minutes and work once |
| Run arbitrary database queries | Tools are fixed, with validated inputs. There is no query tool |
| Follow instructions hidden in a statement | Free text is removed before the model sees anything; the prompt says tool text is data; the model has no dangerous tools anyway |
| Call tools outside its job | Each agent has an allow-list; the open-ended loop only gets read-only tools; refusals appear in the trace |
| Run forever or cost too much | Max 8 tool calls, 4 model steps, 60 s per request; per-user hourly limit; Gemini rate guard and quota cool-down |

## Privacy
- Gemini is only used when the user ticks consent. It receives numbers, categories and dates, plus the user's question with emails/phones/ids redacted. Never statements, descriptions, merchants, account numbers or balances.
- Uploaded statement files are deleted right after reading. Staged rows expire after 7 days (1 day after import).
- Logs contain event names, ids, counts and error *types*. Never questions, prompts, descriptions or amounts. A test checks that an error containing the question text is not logged.
- Execution traces store tool names, dates, sizes and timings, not the question text.
- Conversations expire after 90 days; traces after 30; draft reports after 1 hour.

## Authorisation (who can do what)
| Area | viewer | analyst | admin |
|---|---|---|---|
| Statement upload / review / import (own data) | yes | yes | yes |
| AI chat, reports, traces (own data) | yes | yes | yes |
| MCP tools: summary, transactions, unclassified, statements | yes | yes | yes |
| MCP tools: trends, comparison, anomalies, ratios, forecast, report | no | yes | yes |
| Anyone else's data | no | no | no (admin sees platform stats only) |

## Known limits (be honest)
- The Gemini function-calling loop is tested with a fake model, not live.
- The number check protects amounts, not wording.
- The demo account shares one sandbox database; statement upload is blocked there.
- Imports are recoverable rather than atomic on free hosting without replica sets.
