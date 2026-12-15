# Challenges and Problems — ArthaGrid 2.0 Build Log

A plain-language diary of the problems we hit while building the AI and bank
statement features, and how each one was solved. New entries are added as the
work continues. Each entry has the same shape: **Problem → Why it mattered →
What we did → What to remember.**

---

## Phase 0.5 — Making every user's data private

### 1. The whole app shared one ledger
- **Problem:** In ArthaGrid 1.x there was one big pool of transactions. Every
  signed-in user saw the same numbers. Only the *login* was per-user, not the data.
- **Why it mattered:** Bank statements are very private. If we had imported a
  statement into that pool, every other user would have seen it on their dashboard.
- **What we did:** Every transaction and budget already stored who created it
  (`createdBy`), so we did not need to change any stored data. We made the
  models filter by it automatically.
- **Remember:** Existing users now only see what they created themselves.

### 2. "Remember to filter" is not a safe rule
- **Problem:** About 20 places read transactions (dashboard, analytics, forecast,
  budgets, anomaly checks…). Adding `createdBy` to each one by hand means one
  forgotten spot leaks data, and every future feature (AI tools!) has to remember too.
- **What we did:** One small plugin (`src/config/ownerScope.js`) adds the owner
  filter to *every* find, count, update, delete and aggregate on those models.
  The user comes from the request (`authenticate` stores it in the request's
  async context). New code is protected by default.
- **Remember:** Background jobs and scripts have no signed-in user, so they run
  unfiltered on purpose. `runUnscoped()` is the explicit "I really need
  everything" switch (used only for admin platform-wide counts and the rollup job).

### 3. Aggregations skip normal hooks
- **Problem:** MongoDB `aggregate()` does not run the same hooks as `find()`, so
  the dashboard maths would have ignored the filter.
- **What we did:** The plugin adds a separate step that puts a `$match` at the
  start of every aggregation pipeline. A test proves dashboard totals differ per user.

### 4. The cache could have shown User A's numbers to User B
- **Problem:** The speed-up cache from the performance work was keyed by URL only.
  With private ledgers, two users asking for `/dashboard/summary` would share an answer.
  The "request coalescing" (many identical requests share one calculation) had
  the same problem.
- **What we did:** Cache keys and in-flight keys now include the user. The
  category-suggestion model, which learns from a ledger, is also per user.
- **Trade-off:** Any write still clears the whole cache. That is simple and
  correct; if there are many users, a per-user clear would be the next step.

### 5. Budgets were "one per category for the whole app"
- **Problem:** A unique index on `category` meant only one person in the world
  could have a Food budget.
- **What we did:** The index is now `(createdBy, category)`. Because the database
  already has the old index, we wrote `scripts/migrate-per-user.js` to drop it.
  **Run it once on real deployments.**

### 6. The Postgres monthly summary is for the whole platform
- **Problem:** The pre-computed monthly table has no user column, so using it for
  a user's forecast would show everyone's money.
- **What we did:** A signed-in user's forecast now computes from their own data
  instead of the shared table. The table still exists for system use.
- **Remember:** Adding a user column to that table is a possible later speed-up.

### 7. The weekly email report was the same for everyone
- **What we did:** The email job now builds each recipient's report inside that
  user's own scope.

### 8. The demo sandbox must stay working
- **Problem:** Demo accounts (admin/analyst/viewer) share one demo database on
  purpose, and the viewer should see the same sample data as the admin.
- **What we did:** The demo tenant is exempt from owner filtering. It lives in
  its own database, so real users can never touch it.

### 9. Roles
- **What we did:** Added a permission `write:own_transactions` to every role.
  It will gate statement import and AI tools, which only ever touch the user's
  own data. The old transaction CRUD permissions are unchanged.

### 10. Tests that depended on the shared ledger
- One budget test had an admin create a budget and a viewer read it. That is
  exactly what we no longer allow, so the test now checks both sides (viewer sees
  nothing, owner sees it). New `tests/isolation.test.js` covers lists, 404 on
  other people's records, dashboard totals, cache, budgets, aggregations,
  suggester training data and admin stats.

---

## Phase 1 — Connecting to Google Gemini (free tier)

### 11. Nobody agrees on what the free tier allows
- **Problem:** When we looked up the current free models and limits, blog posts
  disagreed with each other (different request-per-day numbers, even different
  model names), and Google's own page only shows limits inside your AI Studio account.
- **What we did:** We hard-coded **nothing**. The model name comes from
  `GEMINI_MODEL`, and the request rate from `AI_RPM`. `npm run ai:check` asks the
  real API which models *your* key can use and tests one. If `GEMINI_MODEL` is
  empty, AI simply stays off with a clear message.
- **Remember:** Always read your limits in Google AI Studio. Treat blog numbers as rumours.

### 12. "429 Too Many Requests" can mean two different things
- **Problem:** Slow down for a few seconds (per-minute limit) vs. stop for today
  (daily quota). Retrying the second kind just burns time.
- **What we did:** The provider reads the error. A short wait → retry with
  growing delays (max 2 retries). Daily quota → stop immediately, remember it for
  15 minutes (no hammering), count it in a metric, and tell the user clearly.
  Everything non-AI keeps working.

### 13. We should not even send too many requests
- **What we did:** A local "rate guard" allows only `AI_RPM` requests per minute.
  If we would exceed it, the call waits briefly or fails fast with a friendly message.

### 14. The model sometimes answers in the wrong shape
- **Problem:** Even when asked for JSON, models can return bad JSON or invented values.
- **What we did:** Every structured answer is checked against a Zod schema. A bad
  answer gets one retry with feedback, then an error — never silently trusted.
  This is the base for the rule "AI never invents amounts".

### 15. Privacy: prompts must never end up in logs
- **What we did:** The provider logs only the operation, model, token counts and
  timing. A test checks that error messages don't echo the prompt. A `redact()`
  helper strips emails, UPI IDs, phone numbers, PAN, Aadhaar-like numbers and long
  account numbers from text before it could ever be sent out.

### 16. SDK details that bit us
- The SDK's `package.json` can't be `require()`d (strict `exports`), so version
  checks must read the file directly. Installed: `@google/genai` 3.9.0.
- Zod 4's `toJSONSchema` adds a `$schema` key that we strip before sending.
- Tool calling: we turn off the SDK's *automatic* function calling. The model may
  only **ask** for a tool; our code decides whether to run it (and checks the
  user's permission). This keeps the AI from acting on its own.

### 17. Honest limits of what we could verify
- All Phase 1 tests use a **mocked** Gemini client (18 tests). We could not make a
  live call without your API key, so the exact JSON-schema subset Gemini accepts
  is unverified until you run `npm run ai:check`.
