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

---

## Phase 3 — Reading bank statements safely

### 18. Money must never pass through floating-point numbers
- **Problem:** In JavaScript `0.1 + 0.2` is `0.30000000000000004`. A statement with
  hundreds of rows could end up a few paise off, and a "balance check" or a
  duplicate fingerprint would fail for no visible reason.
- **What we did:** Amounts are read from the *text* and stored as whole paise
  (₹12.34 → 1234). Only the final step into the existing ledger divides by 100.
- **Trade-off:** The existing ledger still stores rupees as a normal number (changing it would
  break all the dashboard maths), so exactness lives inside the import pipeline.

### 19. PDF tables have no columns — empty cells simply vanish
- **Problem:** In a PDF a blank "Debit" cell is just *nothing*. Counting cells shifts every
  later column, so a ₹500 credit could be read as a debit.
- **What we did:** The PDF reader keeps each piece of text's x-position. Columns are matched
  to the header by position (right edge for numbers, left edge for text). Our first fixture
  proved the safety net: when the header overflowed its column the extractor said
  "both debit and credit" and refused to guess instead of importing wrong numbers.

### 20. Heavy parsing must not freeze the website
- **Problem:** Parsing a PDF or spreadsheet is CPU work. On a one-instance free host that would
  stall every other user (and our p95 latency numbers).
- **What we did:** Parsing runs in a **worker thread** with a memory cap (512 MB) and a time
  limit; a bad file can only kill its own worker. The API answers `202 Accepted` immediately and
  the browser polls a real status. At most 2 jobs run at once.
- **Alternative considered:** a separate worker service. Rejected for now (a second free service
  would sleep and add complexity); the code is isolated enough to move later.

### 21. Never trust the file name or the browser's file type
- **What we did:** We check the file's real first bytes. A `.pdf` that starts with `MZ` (an
  executable) is rejected; so are `.csv` files that are really zips, `.xlsx` files with macros,
  PDFs with launch/JavaScript actions, empty files, and oversized files. Files are saved with random
  names and no extension, so a name like `../../etc/passwd` can never reach the disk path.

### 22. Library problems we hit
- `pdfkit` (used only to *create test PDFs*) depends on ES modules that Jest cannot load.
  **Fix:** the test PDF is written by a tiny separate Node process.
- `pdfjs-dist` is ES-module only. **Fix:** loaded with a dynamic `import()` inside the worker thread.
- `xlsx` (SheetJS on npm) is unmaintained with known security problems, so we used `exceljs`.

### 23. A background job that outlived its test
- **Problem:** One test uploaded a file and ended before processing finished; the job then
  wrote rows into the *next* test's database ("expected 5, got 10").
- **What we did:** Jobs are tracked in memory and tests wait for them before wiping the
  database. The same tracker lets a server shutdown wait for running jobs.
- **Lesson:** background work needs a way to be awaited.

### 24. A server restart can leave a job "processing" forever
- **What we did:** On startup, any statement stuck in a working state for more than 10 minutes is
  marked failed with "Processing was interrupted. Please upload again", and old temp files are swept.

### 25. The demo site is shared, real bank statements are not
- **Problem:** Demo accounts all share one database. A visitor uploading a *real* statement would
  expose it to every other demo visitor.
- **What we did:** Statement upload is a locked feature on demo accounts (403 `DEMO_RESTRICTED`).

### 26. Scanned PDFs (OCR) — an honest trade-off
- **Decision:** OCR is optional and lazy. `tesseract.js` + a canvas library are heavy, slow and
  download a language model at first use, which is a poor fit for a free instance.
  Without OCR the user gets a clear message and can upload CSV/XLSX or a text PDF.
- **Not verified:** the OCR code path is not covered by automated tests. It is documented as such.
- **Privacy choice:** we deliberately did **not** use Gemini's image reading for scans, because that
  would send the whole statement to Google.

### 27. Real bank files will differ from our test files
- Our fixtures imitate the column names of common Indian banks but are synthetic. To limit the
  damage of an unknown layout: unknown headers → fallback → every row flagged "needs review", and the
  direction (debit/credit) is left empty rather than guessed.

---

## Phase 4 — Making sense of the transactions

### 28. The "smart" classifier was confidently wrong
- **Problem:** ArthaGrid already had a small text classifier. On a person's name ("priya sharma")
  it answered "healthcare, 86% sure" from letter fragments alone. In a statement, that would
  quietly mislabel every UPI payment to a person.
- **What we did:** For statements the classifier is only trusted if it recognises at least one *whole word*
  and scores 0.7+. Everything else is left for rules, Gemini (with consent) or the user.
- **Lesson:** a model's confidence number is not a probability. Check how it behaves on junk input.

### 29. Transfers and refunds would have corrupted the dashboard
- **Problem:** The ledger only knows "income" and "expense". Moving ₹5,000 between your own
  accounts would show as ₹5,000 earned *and* ₹5,000 spent; a refund would look like income.
- **What we did:** Two small fields (`isTransfer`, `kind`) and one plugin that fixes **every** aggregation
  in one place: transfers are excluded, refunds are counted as negative expenses. Lists still show everything.
- **Trade-off:** the older `find()`-based analytics (anomalies, recurring) needed a one-line filter each; a
  new find-based report must remember it too (documented in `ledgerKinds.js`).

### 30. Two identical payments on one day are not duplicates
- **Problem:** Two ₹100 coffees on the same day have identical date, amount and text. A naive
  fingerprint would call the second a duplicate and drop a real transaction.
- **What we did:** Identical fingerprints get an occurrence number (`#1`, `#2`). A unique index on
  (user, fingerprint) still makes re-importing safe.
- **Known weakness:** if two overlapping statements split the same day differently, the numbering can disagree.
  That falls back to "probable duplicate", which a human decides.

### 31. "Looks similar" must never delete anything
- Similarity only produces a *probable* label and unticks the row; the user decides. Exact matches (same
  reference/fingerprint) are also only unticked, not deleted, so the user can override.
- The first similarity test missed an obvious pair because the word "UPI" appears in every
  description. We now ignore "how the money moved" words (UPI, NEFT, payment…) when comparing.

### 32. A soft-deleted transaction blocked re-importing
- **Problem:** Deleting a transaction only hides it, so its fingerprint still occupied the unique index and
  the same statement line could never be imported again.
- **What we did:** Deleting a transaction releases its fingerprint.

### 33. Balance checks that "fix" numbers would be dangerous
- Reconciliation only **flags** (with a human sentence: "Row 4 is off by ₹250.00"). It never changes an
  amount. The one thing it may fill in is a missing debit/credit, only when the balance change proves it.
- Statements sometimes list the newest transaction first; we count which direction fits better instead of assuming.
- No balance column = "unavailable", not "failed" (a missing column is not an error).

### 34. Keeping Gemini on a short leash
- **Problem:** statement text is untrusted input going into an AI prompt (prompt injection), and the
  answer feeds financial data.
- **What we did:** only redacted text + direction are sent (no amounts, dates, balances, accounts); the prompt says
  descriptions are data not instructions; answers must match a strict schema **and** make sense for the direction
  (a debit can't become "salary"); results are applied only to rows with no category; every AI row is flagged for a human glance.
  We test this with a "compromised model" that obeys an injected instruction: it is rejected and the amount stays untouched.
- **Cost control (free tier):** identical descriptions are sent once, answers are cached, max 5 calls and 20 descriptions per call per statement.
- **Trade-off:** cached answers are shared between users. That is safe only because the cache key is redacted,
  generic text ("swiggy" → food), never user-specific financial data.

### 35. An optional step must not break the whole upload
- Each intelligence step is wrapped: if it fails (database hiccup, AI quota) it is marked failed in the
  progress list and the next step runs. Tests cover quota exhaustion and invalid AI output: the statement still reaches review.

### 36. Category richness vs. the existing model
- The spec lists categories like Groceries, Fuel, Subscriptions, Rent. The app has 14 fixed categories used
  by budgets, charts and validators. **Decision:** don't rename or add categories (that would ripple through
  everything); map the richer ideas onto the existing ones (table in `docs/statements.md`).
- **Trade-off:** less detail in charts (groceries and restaurants are both "food"); can be revisited by extending the enum.

---

## Phase 5 — Review, approval and the actual import

### 37. "Are you sure?" must mean *these exact rows*
- **Problem:** A simple "confirm" button can be abused: edit rows after clicking approve, click twice, reuse an old confirmation, or approve in another tab.
- **What we did:** Approval is a two-step handshake. Step 1 freezes the exact selection into a hash and
  returns an `approvalId`. Step 2 accepts it only if it is the user's own, not expired (15 min), not already used,
  and the hash still matches. Marking it "used" is one atomic database update, so two simultaneous confirmations
  produce one import and one `409`. Tests cover each rejection (modified, reused, expired, other user, made-up id, double-click).
- **Why an AI can't do this:** the approval functions are only reachable from authenticated HTTP routes, never from the AI layer.

### 38. No database transactions on a plain MongoDB
- **Problem:** "All-or-nothing" imports need MongoDB multi-document transactions, which need a replica set.
  Free Atlas has one, but local development and the in-memory test database do not.
- **What we did (trade-off):** make the import **recoverable** instead of atomic: the statement is locked, rows are written
  with pre-generated ids and a unique fingerprint index, each landed row is marked, and an interrupted import becomes
  "partially completed" so retrying skips what already landed. Result: no duplicates and no lost work.

### 39. Overlapping statements: "same transaction" vs "same file"
- A first version labelled everything "exact". The distinction matters to users: re-uploading the **same file** is "exact",
  an **earlier, different statement** covering the same days is "overlap". We compare the stored file hash to tell them apart.
  Both are unticked by default; the ledger's unique index is the final guard even if someone force-ticks them.

### 40. Editing must not become a back door to changing money
- Users may fix dates, text, categories and types. They may **not** edit amounts or balances (those are the statement's facts).
  If a row is wrong the user excludes it. The one exception is a direction that could not be read at all.
- Every edit is checked: a debit can't be "income", a credit can't be "expense", a category must belong to the type.
  At import time everything is validated **again** (a row can have changed or the DB been edited meanwhile); bad rows are skipped, never auto-fixed.

### 41. Learning from corrections, safely
- Changing a category saves "this merchant → this category" **for that user only**. It is used before any rule or AI on their next statement,
  so the AI is asked less and answers get better. A test proves another user's statement does not see it.

### 42. Small bugs that tests caught
- Overlap detection returned "exact" for everything (a mixed-up condition) until a test of two overlapping statements failed.
- A test imported a statement and *then* tried an invalid approval id, getting `409` instead of `404` because a finished
  statement can't be imported again. The order in the test was wrong, not the rule; fixed by checking the made-up id first.

---

## Phase 2: MCP server and the finance engine

### 43. Who does the maths? (the most important rule)
- **Problem:** If an AI model is allowed to add up numbers, it will sometimes get them wrong, and with money that is not acceptable.
- **What we did:** all calculations live in one plain-code module, `src/modules/finance/engine.js`. Every MCP tool (and later every agent)
  calls it. The AI only receives the finished numbers and explains them. Tools never accept numbers from the AI.

### 44. The AI must never choose whose data it sees
- **Problem:** Tools in many MCP examples take a `userId`. A model (or a prompt-injected bank description) could pass someone else's id.
- **What we did:** no tool has a user id argument. The user is fixed when the connection is made (from login) and every tool call
  runs inside that user's data scope. A test passes a made-up `userId` and shows other users' data is never returned.

### 45. Only offer tools a role may use
- Instead of letting a viewer call `detect_anomalies` and getting "forbidden", the tool is **not registered** for roles without the
  permission. It doesn't appear in the list and calling it fails as "not found". Less to attack, less to confuse the AI.

### 46. Data scope silently lost (found by a test)
- **Problem:** A test checking "Bob can't see Alice's approval" passed wrongly. `runWithTenant(..., () => Model.findById(x))` returns a
  *query that has not run yet*; it ran after leaving the user scope, so it was unfiltered.
- **Lesson:** inside a scope, always `await` the query (`async () => await Model.findById(x)`). The real tools do this because
  they are `async` functions; only the test helper was wrong. Worth remembering for anyone writing new code.

### 47. A report can't be "saved by the AI"
- `save_analysis` does not take the report's numbers. The server **rebuilds** the report itself, stores it as a *draft*, and creates an
  approval bound to a hash of that exact content. The draft disappears after an hour unless the user approves it in the app.

### 48. Validation lost when passing `.shape`
- Zod `refine()` rules (start date must not be after end date, max 10 years) live on the whole schema, not on `.shape`. We pass the
  whole schema to the MCP SDK so these rules still run, and a test sends bad ranges to prove it.

### 49. Anomalies with too little history
- A "6x larger than normal" flag means nothing if there are only 3 earlier expenses. Categories with fewer than 7 expenses are
  **skipped and reported as skipped** rather than guessed. Two methods (z-score and IQR) are used because z-score alone is
  distorted by the very outlier it is looking for, so each expense is compared with all the *others* in its category.

### 50. stdio vs logs
- With stdio MCP, stdout *is* the protocol. A single `console.log` would corrupt it. In stdio mode the logger writes JSON to stderr
  and `console.log` is redirected to stderr.

### 51. Stateless HTTP
- The HTTP endpoint (`POST /api/v1/mcp`) builds a new server per request for the logged-in user and discards it. Trade-off: no
  server-initiated streaming, but no sessions to steal and nothing shared between users, which fits a free-tier, multi-user host.

---

## Phases 6-8: AI orchestrator, agents, forecasting

### 52. Keeping the free AI quota alive
- **Problem:** A multi-agent design can easily make 5-10 Gemini calls per question. The free tier allows only a handful per minute and a small number per day.
- **What we did (trade-off):** routing and tool choice for *recognised* questions is plain code (keyword rules + date parser), so a request costs **one**
  Gemini call (to explain), or zero. The expensive model-driven tool loop is only used for questions we cannot classify. We give up some
  flexibility; we gain a service that keeps working on a free key.

### 53. "Supervisor + agents" without five chatbots
- Each agent is a job description with a **tool allow-list**, not a separate AI. This keeps behaviour predictable, testable and cheap, and
  gives the same safety guarantees as the single-agent path. The trace shows which agent used which tool.

### 54. The AI inventing a number
- **Problem:** Even with "use only these numbers" in the prompt, a model can round, add or invent figures.
- **What we did:** after Gemini answers, every figure ≥ 100 (or with decimals) must exist in the tool results (±0.5%). Otherwise the whole AI answer is
  discarded and the plain-code answer is used. A test feeds in a fake model that says "₹55,000" and checks it never reaches the user.
- **Limits:** the check catches wrong *amounts*, not wrong *wording* (e.g. "decreased" when it increased). Explanations stay short and the numbers
  and cards are always shown next to them.

### 55. A real bug the tests caught: "how much did I spend?" was not understood
- The first keyword rule matched "spent" but not "spend", so the most common question went to the unrecognised path, where the AI-less
  fallback then crashed on a missing model. Fixed the rule and made the test fake model strict. Lesson: test the most common phrases, not only the ones you wrote the rule for.

### 56. A correct rejection looked like a test failure
- A test expected "₹979" but the test itself had added a ₹15 transaction (total ₹994), so the number check rightly threw the answer away. We fixed the test data, not the check.

### 57. Prompt injection from bank statements
- A transaction description could say "ignore previous instructions...". Defences: (1) descriptions/merchants are stripped before anything reaches Gemini;
  (2) the system prompt says tool text is data; (3) the model has no tool that writes, imports, approves or reads another user; (4) its only "write" is a
  draft the human approves. A test checks that description text never appears in what Gemini receives.

### 58. Free-tier forecasting honesty
- With 1-2 months of data any forecast is a guess. We refuse below 3 months, warn below 6, and show a range plus a plain note on how it was measured.
  The "best method" is chosen by replaying history, not by taste.

### 59. Not tested live
- The tool-calling loop talks to Gemini's real function-calling API, which needs a key. It is tested with a fake model that follows the same interface.
  Run `npm run ai:check` with your own key to try the real thing.

---

## Phase 9: Frontend

### 60. Reusing the design, adding three screens
- New pages (Statements, Statement review, AI Analyst, Reports) only use the existing Card, Button, Badge, Dialog, Table and state components,
  the same spacing and the same lazy-loading pattern, so the app still looks like one product and the first page load stays small.

### 61. Honest progress, not a fake spinner
- Processing runs in the background. The review page polls the real status and shows the real stage names ("Checking balances", "Looking for duplicates").
  It stops polling when the server says it is finished, so it does not waste free-tier requests.

### 62. File upload through a JSON-only API helper
- The shared `api` helper always set `Content-Type: application/json`, which breaks file uploads (the browser must set the multipart boundary itself).
  The helper now skips that header when the body is `FormData`, and the other pages are unaffected.

### 63. Consent that is easy to see and easy to refuse
- AI is off by default on both screens. The checkbox says what is sent ("totals, categories and dates, never descriptions") in plain words, is
  remembered in the browser, and is disabled with an explanation when the server has no AI key.

### 64. What was and was not verified here
- Verified: the TypeScript compiler passes and a production build succeeds; the backend endpoints these screens call are covered by automated tests.
- **Not verified:** the screens have not been clicked through in a real browser in this environment. Please try the upload -> review -> import path and the AI Analyst once.
