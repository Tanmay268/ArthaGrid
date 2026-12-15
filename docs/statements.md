# Bank Statement Import

Upload a bank statement instead of typing every transaction. ArthaGrid reads it,
shows you a review table, and only adds the transactions **you approve**.

> Status: extraction (Phase 3) is built. Categorisation, duplicate detection and
> reconciliation (Phase 4) and the review/confirm/import step (Phase 5) are
> documented below as they are added.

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
| DELETE | `/api/v1/statements/:id` | delete statement + staged rows (imported transactions stay) |

## Limitations (honest list)
- Tested with **synthetic** statements in the layouts of common Indian banks, not real
  bank files. Real statements vary; the fallback and review screen exist for that reason.
- PDF columns are found by position. Heavily unusual layouts (multi-column pages, merged cells)
  may fall back to review mode.
- The OCR path is implemented but not exercised in automated tests.
- Day-first dates (03/04/2026 = 3 April) are assumed.
