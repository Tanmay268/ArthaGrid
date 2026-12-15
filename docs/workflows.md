# Workflows — how each feature works, step by step

Plain-language walk-throughs with a diagram for each. Every feature added in
ArthaGrid 2.0 gets an entry here. (Diagrams are Mermaid; GitHub and VS Code render them.)

---

## W1. Every request only sees its owner's data  *(Phase 0.5)*

1. The browser sends `Authorization: Bearer <token>`.
2. `authenticate` checks the token, loads the user, and stores **who they are** in the
   request's async context (`runWithTenant(tenant, next, userId)`).
3. Any code that later asks the database for transactions or budgets goes through
   the `ownerScope` plugin, which silently adds "…and only rows owned by this user".
4. Caches and the category suggester use a key that includes the user, so nothing is shared.
5. Background jobs have no user in context, so they run unfiltered *on purpose* (`runUnscoped`).

```mermaid
flowchart LR
  A[Request + token] --> B[authenticate]
  B -->|stores userId in context| C[Controller / Service]
  C --> D[Transaction.find / aggregate]
  D --> E[ownerScope plugin adds createdBy = userId]
  E --> F[(MongoDB)]
  G[Cron / seed script] -->|no user: unfiltered by design| D
```

---

## W2. One call to Gemini  *(Phase 1)*

1. Caller asks the provider (e.g. "give me JSON matching this schema").
2. If a quota cool-down is active → fail immediately with a clear "quota used up" message.
3. The local rate guard checks we are under `AI_RPM` requests/minute (waits briefly or fails fast).
4. Call Gemini with a timeout.
5. Error? Short rate limit → wait (growing delay) and retry, at most `AI_MAX_RETRIES`.
   Daily quota → stop, start a 15-minute cool-down, count a metric.
6. Success: check the answer against the Zod schema. Wrong shape → one retry with feedback → else an error. Never trusted blindly.
7. Metrics and token counts are recorded. The prompt text is **never** logged.

```mermaid
flowchart TD
  S[generateStructured] --> C{Quota cool-down?}
  C -->|yes| Q[Error: quota used up]
  C -->|no| R[Rate guard]
  R --> G[Gemini API]
  G -->|429 per-minute / 503| B[Backoff + retry, bounded]
  B --> G
  G -->|daily quota| CD[Start cool-down] --> Q
  G -->|answer| V{Matches Zod schema?}
  V -->|no, first time| G
  V -->|no, again| X[Invalid-output error]
  V -->|yes| OK[Validated data + usage]
```

---

## W3. Uploading a bank statement  *(Phase 3)*

1. **Upload** `POST /api/v1/statements/upload`: login + rate limit (20/hour/user). The file goes
   to a private temp folder under a *random name* (the real name is only kept as a label).
2. **Validate**: extension, real file bytes ("magic number"), size, no executables/archives/macros/scripts.
   Reject → file deleted, clear error.
3. A record is created (`StatementImport`) and the API answers **202 Accepted** at once. The user
   never waits for parsing.
4. **Background job** (max 2 at a time), parsing inside a **worker thread** with a memory cap and
   a time limit, so a bad file cannot freeze or crash the API:
   - PDF → text with positions; CSV → rows; XLSX → rows.
   - PDF with almost no text = scanned → OCR if enabled, otherwise a clear failure.
5. **Extract**: find the header row, map columns by name (or by x-position in PDFs), read dates and
   amounts *exactly* (integer paise), decide debit/credit, find reference, payment mode, counterparty.
   Unknown layout → fallback strategy, everything marked "needs review".
6. The **original file is deleted** immediately. Only the extracted rows stay (staging) for 7 days.
7. Status moves to `awaiting_confirmation`. The UI polls `/status` for real stage names and times.

```mermaid
sequenceDiagram
  participant U as User / Browser
  participant API as Express API
  participant W as Worker thread
  participant DB as MongoDB
  U->>API: POST /statements/upload (file)
  API->>API: validate bytes, size, type
  API->>DB: create StatementImport (validating)
  API-->>U: 202 + id
  API->>W: parse file (time + memory limits)
  W-->>API: raw rows
  API->>API: extract + normalise (exact paise)
  API->>API: delete original file
  API->>DB: save staged StatementRow records
  API->>DB: status = awaiting_confirmation
  U->>API: GET /statements/:id/status (polling)
  API-->>U: real stage names and times
```

---

## W4. After extraction: the intelligence steps  *(Phase 4)*

1. **Reconcile balances** — check each row's running balance; flag rows that do not follow; fill a missing debit/credit only if the balance proves it.
2. **Categorise** — your learned merchants → rules → on-server classifier → Gemini (only with consent) → otherwise left blank for you.
3. **Recurring** — same merchant, steady amount, regular spacing (this statement + your ledger) → marked recurring.
4. **Check duplicates** — fingerprint / reference / similarity against your own ledger.
5. **Prepare preview** — compute "needs review" and the summary numbers; rows that cannot be imported yet (no direction/date) are unselected.
6. Status becomes `awaiting_confirmation`. If any step fails it is skipped and noted; the user can still review by hand.

```mermaid
flowchart TD
  X[Extracted rows] --> R[1 Reconcile balances]
  R --> C[2 Categorise]
  C --> RC[3 Recurring]
  RC --> D[4 Duplicate check]
  D --> P[5 Prepare preview]
  P --> A[awaiting_confirmation]
  R -. step fails .-> C
  C -. step fails .-> RC
```

## W5. Categorising one transaction  *(Phase 4)*

```mermaid
flowchart TD
  T[Transaction text + direction] --> M{Your earlier choice for this merchant?}
  M -->|yes| M1[Use it - source merchant_map]
  M -->|no| RU{Keyword rule matches?}
  RU -->|yes| RU1[Use it - source rule. Transfer / refund / category]
  RU -->|no| CL{Classifier knows a whole word and score >= 0.7?}
  CL -->|yes| CL1[Use it - source classifier]
  CL -->|no| AI{Consent given and AI available?}
  AI -->|yes| G[Send REDACTED text only to Gemini]
  G --> V{Valid per schema and direction?}
  V -->|yes| G1[Use it, always flagged for review]
  V -->|no| U[Leave uncategorised]
  AI -->|no| U
```

## W6. Duplicate detection  *(Phase 4)*

```mermaid
flowchart TD
  R[Staged row] --> F{Same fingerprint in your ledger?}
  F -->|yes, same file or manual| E[exact]
  F -->|yes, earlier other statement| O[overlap]
  F -->|no| RF{Same bank reference and amount?}
  RF -->|yes| E
  RF -->|no| S{Same direction + amount, date within 2 days, similar text?}
  S -->|yes| PR[probable - needs review]
  S -->|no| N[new]
  E --> H[Unselected by default]
  O --> H
  PR --> H
```

## W7. Balance reconciliation  *(Phase 4)*

1. Need at least two rows with balances, otherwise the result is "unavailable" (not "failed").
2. Count which direction the statement runs (oldest-first or newest-first) by how many neighbouring pairs fit.
3. Walk in date order: `previous + credit − debit` must equal this balance. Mismatching rows are flagged.
4. Check the first row against the opening balance and the last against the closing balance when known.
5. Result: `passed`, `partial` (some rows off) or `failed`. Amounts are never modified.

## W8. Transfers and refunds in analytics  *(Phase 4)*

Every aggregation on the ledger passes through one plugin (`config/ledgerKinds.js`):
transfers are removed; refund rows are turned into negative expenses. List screens and the running balance are unaffected, so the user still sees everything.

---

## W9. Reviewing and importing  *(Phase 5)*

1. The user opens the preview: rows + summary. Held-back duplicates are unticked.
2. The user edits rows (category, type, date, description), ticks/unticks, excludes. Each edit is checked
   (a debit cannot be income, category must belong to the type, dates must be real). Amounts are read-only.
3. **Request approval**: the server freezes the selected rows into a fingerprint (hash) and a summary → `approvalId` (15 min).
4. The user reads "this will create N records, ₹X out, ₹Y in" and clicks **Import Selected Transactions**.
5. **Confirm**: the approval must be (a) the user's own, (b) unexpired, (c) unused, (d) for exactly the same selection.
   It is then consumed in one atomic step, so a double-click or two tabs cannot import twice.
6. The statement is locked (`importing`). Each row is re-validated and re-checked for duplicates, then written.
7. Caches are cleared; the dashboard shows the new data. Summary: imported, skipped (with reasons), totals.

```mermaid
sequenceDiagram
  participant U as User
  participant API as API
  participant A as Approval store
  participant L as Ledger (Transaction)
  U->>API: PATCH rows (edit / exclude / select)
  U->>API: POST import-approval
  API->>A: create approval (hash of exact selection, 15 min)
  API-->>U: summary + approvalId
  U->>API: POST confirm-import {approvalId}
  API->>A: validate + consume atomically (owner, expiry, unused, same hash)
  A-->>API: ok
  API->>API: lock statement, re-validate rows, re-check duplicates
  API->>L: insert rows (unique fingerprint index)
  API->>API: clear caches, save summary
  API-->>U: imported N, skipped M (reasons)
```

## W10. Human approval  *(Phase 5; reused by AI reports in Phase 8)*

```mermaid
flowchart TD
  P[Prepared action: exact selection] --> H[Hash it]
  H --> AP[Approval: user, kind, resource, hash, expires in 15 min]
  AP --> C{User confirms}
  C --> O{Is it the user's own approval?}
  O -->|no| R404[404 not found]
  O -->|yes| E{Expired?}
  E -->|yes| R410[410 expired]
  E -->|no| S{Already used?}
  S -->|yes| R409[409 used]
  S -->|no| M{Hash still matches the current data?}
  M -->|no| R409b[409 selection changed]
  M -->|yes| X[Atomically mark used, then run the action]
```

**Why an AI agent cannot approve its own work:** approvals are only created and consumed by the HTTP routes behind the user's login. No
function the AI layer can call creates or consumes one.

## W11. An MCP tool call  *(Phase 2)*

```mermaid
sequenceDiagram
  participant C as MCP client (agent / Claude Desktop)
  participant T as Transport (in-memory / stdio / HTTP)
  participant S as Per-user MCP server
  participant E as Finance engine
  participant D as MongoDB (owner-scoped)
  C->>T: tools/call get_financial_summary {dates}
  Note over T: HTTP: login token checked + rate limit first
  T->>S: request (server was built for THIS user and role)
  S->>S: Zod validation (dates, limits). Unknown tool for this role = not found
  S->>E: run inside the user's data scope
  E->>D: queries (filtered to this user automatically)
  D-->>E: rows
  E-->>S: numbers (rupees, 2 decimals)
  S-->>C: JSON result + metrics recorded (no data in logs)
```

**What the AI can and cannot do here:** read the user's summaries, trends, anomalies and statements; *propose* a report draft or category
suggestions. It cannot write transactions, import statements, approve anything, or choose another user.

## W12. Saving a report  *(Phase 2 propose, Phase 8 approve)*
1. The assistant calls `save_analysis` with only dates and a type.
2. The server recomputes the report and stores a **draft** (expires in 1 hour) plus an approval bound to the draft's hash.
3. The app shows "Save this report?". Only the user's click, through the logged-in API, can approve it.
4. Not approved in time: the draft is deleted automatically.

## W13. An AI Analyst request  *(Phases 6-7)*

```mermaid
flowchart TD
  U[User asks a question + consent choice] --> V[Validate: 2-1000 chars, logged in, rate limit]
  V --> E[Create execution record]
  E --> R[Supervisor: classify intent + date range in plain code]
  R -->|recognised| P[Plan tools for the right agent]
  R -->|unrecognised| L{AI allowed?}
  P --> T[Run tools via MCP: allow-list, validation, user scope]
  L -->|yes| LOOP[Gemini picks read-only tools, max 4 steps]
  L -->|no| HELP[Run summary + help text]
  LOOP --> T
  T --> C{User consented AND AI available?}
  C -->|no| D[Plain-code answer from results]
  C -->|yes| X[Gemini explains sanitized results]
  X -->|quota / error / timeout| D
  X --> N{Every amount found in the results?}
  N -->|no| D
  N -->|yes| A[Use AI answer]
  D --> S[Save conversation + trace, update metrics]
  A --> S
  S --> O[Reply: answer, mode, agents, data cards, pending approval]
```

## W14. Quota exhausted  *(Phase 6)*
1. Gemini replies "daily quota exceeded". The provider starts a 15-minute cool-down so we stop asking.
2. The orchestrator records `fallbackReason: quota` and answers from the computed results.
3. The user sees: "The free AI quota is used up for now. This answer was built directly from your data."
4. The numbers are identical either way, because the AI never produced them.

## W15. Forecast  *(Phase 8)*
```mermaid
flowchart LR
  H[Last up to 12 complete months] --> Z[Trim months before the first data]
  Z --> Q{3+ months?}
  Q -->|no| NO[Say more history is needed]
  Q -->|yes| M[Replay history with 4 methods]
  M --> B[Pick lowest average miss]
  B --> F[Project N months + 80% range + caveats]
```

## W16. Uploading and importing a statement in the app  *(Phase 9)*

```mermaid
flowchart TD
  A[Statements page: choose file, optional AI consent] --> B[POST /statements/upload -> 202]
  B --> C[Review page polls /status every 1.5 s and shows the real stages]
  C -->|failed| F[Plain-language reason + back link]
  C -->|finished| D[Preview: counts, balance check, rows]
  D --> E[User edits categories, ticks/unticks rows]
  E --> G[Review import -> POST /import-approval]
  G --> H[Dialog shows exactly what will be added]
  H -->|Cancel| D
  H -->|Import now| I[POST /confirm-import with approvalId]
  I --> J[Every cached number in the app is refreshed]
```
The same approval rules as W10 apply. If the user changes a row after opening the dialog, the old approval no longer matches and the server refuses it.

## W17. Approving an AI report in the app  *(Phase 9)*
1. The AI Analyst answer shows an amber box "The assistant prepared a report draft".
2. **Approve and save** calls `POST /ai/approvals/:id {approve}`. **Discard** deletes the draft.
3. Saved reports appear under *Reports*, where the full numbers and the list of data limits can be read.
