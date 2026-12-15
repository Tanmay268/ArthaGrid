# ArthaGrid MCP server

The MCP (Model Context Protocol) server lets an AI assistant use ArthaGrid's finance features in a controlled way.
Server name: `arthagrid-mcp-server`. Code: `src/modules/mcp/`. All numbers come from `src/modules/finance/engine.js`.

## Ways to connect
| Transport | How | Used by |
|---|---|---|
| In-memory | `connectInProcess(ctx)` | ArthaGrid's own AI orchestrator (no network) |
| Streamable HTTP | `POST /api/v1/mcp` with `Authorization: Bearer <login token>` | Remote MCP clients. Stateless; 120 requests/min |
| stdio | `ARTHAGRID_MCP_TOKEN=<token> npm run mcp:stdio` | Desktop MCP clients on your own machine |

## Security model
- The user is known from the login token. **No tool accepts a user id.**
- Each role only sees the tools its permissions allow (viewers: summary, transactions, unclassified; analysts and admins: everything; statement tools need `write:own_transactions`, which every role has for their *own* data).
- Tools never write transactions and cannot approve anything. `save_analysis` only creates a draft that the user approves in the app.
- Free text from bank statements is marked "untrusted"; prompts tell the model to treat it as data.
- Logs contain tool names and error messages only: never arguments or results.

## Tools
| Tool | What it does |
|---|---|
| `get_financial_summary` | Income, expenses, net, savings rate, category shares |
| `analyze_revenue_trends` | Weekly / monthly / quarterly income and expenses with growth |
| `compare_expenses` | Two periods by category, biggest contributors to an increase |
| `get_transaction_details` | Filtered list, max 50 per call |
| `detect_anomalies` | z-score + IQR outliers with evidence and a "not fraud" caveat |
| `calculate_financial_ratios` | Savings rate, expense/income, MoM growth, concentration |
| `forecast_spending` | 1-12 month projection; 4 methods, best chosen by backtest; range + caveats; needs 3+ months |
| `generate_financial_report` | Full deterministic report (not saved) |
| `save_analysis` | Draft + approval request; user must approve |
| `get_imported_statements` | Recent statement uploads |
| `get_unclassified_transactions` | Ledger and staged rows without a category |
| `analyze_statement_import` | Counts and totals for one staged statement |
| `categorize_transactions` | Category *suggestions* only (Gemini only with that statement's consent) |

## Resources and prompts
Resources: `finance://dashboard/summary`, `finance://transactions/recent`, `finance://analytics/schema`, `finance://analytics/available-metrics`, `finance://statements/recent`, and templates `finance://reports/{reportId}`, `finance://statements/{statementId}/summary`.
Prompts: monthly-financial-review, investigate-expense-anomaly, quarterly-performance-analysis, financial-health-assessment, analyze-bank-statement, categorize-unclassified-transactions, review-statement-import.

## Anomaly method (plain language)
Every expense is compared with all the *other* expenses in the same category. It is flagged if it is far above the average (z-score) or above the
"normal range" box-plot fence (Q3 + k×IQR). Sensitivity low/medium/high sets how strict that is. Categories with fewer than 7 expenses are skipped, and the result says so.

## Trying it
```
npm run mcp:stdio      # with ARTHAGRID_MCP_TOKEN set
npx @modelcontextprotocol/inspector node scripts/mcp-stdio.js
```
