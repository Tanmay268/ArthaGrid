# Bank Statement Import

Upload a bank statement instead of typing every transaction. ArthaGrid reads it,
shows you a review table, and only adds the transactions **you approve**.

> Status: complete for the backend — extraction, intelligence, review, approval and
> import (Phases 3-5). The upload/review screens come in Phase 9.

## Supported files
| Type | How it is read |
|---|---|
| **CSV** | Any delimiter (`, ; tab |`), UTF-8 or UTF-16, text before the table is allowed |
| **XLSX** | The sheet with the most rows; formulas, rich text and dates are handled |
| **PDF (text)** | Text with positions, so empty cells never shift columns |
| **PDF (scanned)** | Needs optional OCR — see "OCR" below |

Limits (all configurable): file size `STATEMENT_MAX_FILE_SIZE_MB` (10), rows
`STATEMENT_MAX_ROWS` (5000), PDF pages `STATEMENT_MAX_PAGES` (50), parse time
`STATEMENT_PARSE_TIMEOUT_SECONDS` (60).

## How a file is read
1. **Validation** (`validation/fileValidator.js`) checks what the file *really is*, not what it is called.
2. **Parsing** (`parsers/`) turns each format into one common grid of rows and cells, in a worker thread.
3. **Extraction** (`extraction/tableExtractor.js`):
   - Finds the header row (first 80 rows) by recognising column names such as
     *Narration, Particulars, Withdrawal Amt, Deposit Amt, Dr/Cr, Closing Balance*.
   - **Header strategy** — map columns by name (CSV/XLSX) or by x-position (PDF).
   - **Fallback strategy** — if no header is found, look for "date + amounts" in each
     row. Every such record is marked *needs review* and its direction is **not guessed**.
4. **Bank adapters** (`extraction/banks.js`) are small data entries: how to recognise a bank
   and its extra column names. Adding a bank = adding one entry.

## The normalised record
```json
{
  "transactionDate": "2026-12-01", "valueDate": null,
  "rawDescription": "UPI-SWIGGY-402312345678-FOOD ORDER",
  "description": "UPI-SWIGGY-402312345678-FOOD ORDER",
  "direction": "debit", "directionSource": "column",
  "debitPaise": 50000, "creditPaise": 0, "amountPaise": 50000,
  "balancePaise": 1250000, "referenceNumber": "402312345678",
  "paymentMode": "UPI", "counterparty": "FOOD ORDER",
  "currency": "INR", "confidence": 0.95, "flags": []
}
```
- **Money is integer paise** (`₹500.00 = 50000`). It is read from the text, never through
  floating point, so totals and fingerprints are exact.
- The **original** description is always kept next to the cleaned one.
- `confidence` is a rule-based score ("how clean was this row"), **not** a probability.
- `directionSource` says *why* we think it is a debit or credit: `column`, `indicator`
  (Dr/Cr), `sign`, or `sign_assumed` (weakest, flagged for review).

## Intelligence (what happens after extraction)
Steps run in this order (`services/intelligence.service.js`); a failing step never loses your rows.

1. **Reconciling** — checks `previous balance + credit − debit = balance` for every row, in date order
   (it detects newest-first statements). It **never edits an amount**. A row that does not follow is flagged
   `balance_mismatch` and the note says by how much it is off. If there is no balance column the result is
   *unavailable*, not *failed*. The only thing it may fill in is a missing debit/credit, and only when the balance change proves it.
2. **Categorising** — first answer wins:
   1. your own earlier choices (`TransactionCategoryMapping`, per user)
   2. keyword **rules** (`categorization/rules.js`) including transfers and refunds
   3. ArthaGrid's on-server text classifier (only if it recognises a whole word and scores ≥ 0.7)
   4. **Gemini**, only for what is still unknown **and only if you ticked the consent box**
   5. otherwise the row stays *uncategorised* for you
3. **Checking duplicates** — against your existing ledger (see below).
4. **Preparing the preview** — sets "needs review" flags and the summary counts.

### Categories
We kept ArthaGrid's existing categories (nothing renamed). Richer ideas map onto them:

| Idea | Stored as |
|---|---|
| Groceries, Dining | `food` |
| Fuel, Travel | `transport` |
| Rent | `housing` |
| Subscriptions | `entertainment` |
| Loan payments, Bank charges, Cash, Insurance | `other_expense` |
| Interest | `other_income` |
| **Transfers** | not a category: a *kind* (`isTransfer`) |
| **Refunds** | not a category: a *kind* (`kind: refund`) |

### Transfers and refunds
- **Transfers** between your own accounts are stored (you can see them) but **left out of income and
  expense totals** everywhere (dashboard, analytics, budgets, reports).
- **Refunds** are stored as money in, but analytics treat them as a *negative expense*: a ₹500 refund on
  shopping lowers shopping spend rather than counting as income.
- A credit is never assumed to be income. An unrecognised credit stays for your review; a credit from a
  shop-like merchant is suggested as a refund.
- If the same amount left another of your accounts around the same date, the row is flagged `possible_transfer_pair`.

### Duplicate detection
Compared with **your own** ledger only:

| Status | Meaning | Default |
|---|---|---|
| `exact` | same bank reference + amount, or same fingerprint, from the same file (or typed by you) | not selected |
| `overlap` | same reference/fingerprint, but from an **earlier, different statement** (overlapping periods) | not selected |
| `probable` | same direction and amount, date within 2 days, similar details (or same day as a manual entry) | not selected, needs review |
| `new` | nothing matches | selected |

The **fingerprint** hashes user + account + date + direction + amount + the letters of the description (digits and
reference numbers are ignored so two statements agree). Identical payments on one day get `#1`, `#2`, so you can still import both.
Similarity only ever *flags*; it never throws a transaction away. Soft-deleting a transaction frees its fingerprint.

### Gemini and your privacy
- Off unless you consent when uploading (`aiConsent=true`) **and** AI is configured.
- Only **redacted descriptions** and "money out / money in" are sent. **Never** amounts, dates, balances,
  account numbers, names of banks, or reference numbers. Emails, UPI IDs, phone numbers, PAN, Aadhaar-like and long numbers are masked first.
- Identical descriptions are sent once; common answers are cached in memory (generic knowledge, shared safely).
  At most `AI_MAX_CALLS_PER_STATEMENT` (5) calls per statement, 20 descriptions per call.
- The answer must match a strict schema; an impossible one (a debit labelled "salary", an unknown category) is thrown away.
  Descriptions are treated as untrusted text, so "ignore previous instructions" inside a narration does nothing.
- AI-suggested rows are always marked for a human glance.
- Check Google's current Gemini API terms before enabling it: free tiers commonly allow the provider to review
  submitted content. That is exactly why consent is required and why so little is sent.
- If the quota is used up or Gemini is down, categorising simply stops there; everything else continues.

## Reviewing and importing
1. **Look** at `GET /statements/:id/preview` — rows plus a summary (detected, valid new, duplicates, need review, uncategorised, debit/credit totals).
2. **Correct** rows with `PATCH /statements/:id/rows/:rowId`: date, description, category, type
   (income / expense / transfer / refund), select or exclude. Amounts and balances can **never** be edited
   (they come from the statement; if one is wrong, exclude the row). A direction can only be supplied when it could not be read.
   Changing a category teaches ArthaGrid: next time that merchant gets your category (only for you).
3. **Select** with `PATCH /statements/:id/selection` (`all_valid` skips held-back duplicates; those need a conscious per-row choice).
4. **Approve**: `POST /statements/:id/import-approval` freezes exactly the selected rows and tells you how many records
   will be created and the debit/credit totals. You get an `approvalId` valid for 15 minutes.
5. **Confirm**: `POST /statements/:id/confirm-import { approvalId }`. The server then:
   - checks the approval is yours, unexpired, unused and **matches the current selection exactly** (any edit after step 4 voids it),
   - locks the statement so a second import cannot start,
   - re-validates every row (date, amount, direction, category) and skips — never "repairs" — bad ones,
   - re-checks duplicates against the ledger,
   - writes the records (the unique fingerprint index makes repeats and races harmless),
   - clears caches so dashboards update immediately, and returns a summary (imported / skipped with reasons).
6. A record imported from a statement looks like a normal transaction plus provenance:
   `source: bank_statement`, `statementImportId`, `sourceTransactionReference`, `fingerprint`, `importedAt`, `categorySource`, `reviewStatus`.
   Rows left with no category are saved as `other_income` / `other_expense` with `reviewStatus: needs_review`.

Safe to retry: if an import is interrupted the statement becomes *partially completed*; confirm again and already-imported rows are skipped.
`POST /statements/:id/reprocess` re-runs categorisation and duplicate checks (rows you edited are kept), for example after you consent to AI.

## Privacy and safety
- Files are stored in a private temp folder under random names and **deleted right after reading**
  (also on failure; a sweep at startup removes leftovers).
- Nothing from a statement is written to logs.
- Extracted rows are kept for 7 days for review, then removed automatically (`STATEMENT_STAGING_DAYS`).
- Every statement and row belongs to one user; others get a 404.
- Demo accounts cannot upload (the demo sandbox is shared).
- Parsing runs in a worker thread with a 512 MB memory cap and a time limit.

## OCR (scanned PDFs)
A PDF with almost no text is treated as a scan. OCR is **off by default** because it is slow and
heavy. To enable: `npm install tesseract.js @napi-rs/canvas` and set `STATEMENT_OCR_ENABLED=true`.
It runs locally; no page image leaves the server. Without it, a scanned PDF fails with a clear message.

## API (so far)
| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/statements/upload` | multipart field `file` → `202` + id |
| GET | `/api/v1/statements` | history (paged) |
| GET | `/api/v1/statements/:id` | details and summary |
| GET | `/api/v1/statements/:id/status` | real processing stages |
| GET | `/api/v1/statements/:id/preview` | extracted rows (`?filter=review|duplicates|uncategorized`) |
| PATCH | `/api/v1/statements/:id/rows/:rowId` | correct a row |
| PATCH | `/api/v1/statements/:id/selection` | select all valid / none |
| POST | `/api/v1/statements/:id/reprocess` | re-run intelligence |
| POST | `/api/v1/statements/:id/import-approval` | step 1: freeze selection, get approval id |
| POST | `/api/v1/statements/:id/confirm-import` | step 2: import with the approval id |
| DELETE | `/api/v1/statements/:id` | delete statement + staged rows (imported transactions stay) |

## Limitations (honest list)
- Tested with **synthetic** statements in the layouts of common Indian banks, not real
  bank files. Real statements vary; the fallback and review screen exist for that reason.
- PDF columns are found by position. Heavily unusual layouts (multi-column pages, merged cells)
  may fall back to review mode.
- The OCR path is implemented but not exercised in automated tests.
- Transfers are labelled and excluded from totals, but a matching pair across two accounts is only *flagged* (`possible_transfer_pair`), not auto-linked.
- MongoDB multi-document transactions need a replica set (free Atlas has one, a local standalone does not), so the import is made *recoverable* (per-row writes, unique index, resumable) rather than all-or-nothing.
- Day-first dates (03/04/2026 = 3 April) are assumed.
