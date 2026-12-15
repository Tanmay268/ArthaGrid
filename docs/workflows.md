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
