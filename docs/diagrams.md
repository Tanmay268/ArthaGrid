# ArthaGrid 2.0 diagrams

Plain pictures of how the new parts fit together. They render on GitHub.

## 1. System overview
```mermaid
flowchart LR
  UI[React app] -->|HTTPS + login token| API[Express API]
  EXT[External AI client] -->|MCP: HTTP or stdio| MCP[MCP server]
  API --> ST[Statement pipeline]
  API --> ORCH[AI orchestrator]
  ORCH -->|in-memory MCP| MCP
  MCP --> ENG[Finance engine: plain code]
  ST --> DB[(MongoDB, owner-scoped)]
  ENG --> DB
  ORCH -->|optional, consent only, sanitized| GEM[Gemini free tier]
  ORCH --> DB
```

## 2. MCP server
```mermaid
flowchart TD
  C[Client] --> T{Transport}
  T -->|in-memory| S
  T -->|stdio + token env| S
  T -->|HTTP POST + login| S
  S[Per-user server: role decides which tools exist]
  S --> V[Zod validation]
  V --> W[Run inside the user's data scope]
  W --> E[Finance engine / read-only services]
  S --> R[Resources: finance://...]
  S --> P[Prompts]
```

## 3. Orchestrator
See W13 in [workflows.md](workflows.md): classify -> plan -> tools -> optional explanation -> number check -> fallback -> save trace.

## 4. Multi-agent supervision
```mermaid
flowchart TD
  SUP[Supervisor: rules decide the intent] --> A1[Analytics agent]
  SUP --> A2[Anomaly agent]
  SUP --> A3[Transaction intelligence agent]
  SUP --> A4[Forecasting agent]
  SUP --> A5[Reporting agent]
  A1 & A2 & A3 & A4 & A5 --> TOOLS[Only the tools on their allow-list]
  TOOLS --> RES[Results]
  RES --> SUP
  SUP --> ANS[One answer: AI explanation or plain-code fallback]
```

## 5. Statement pipeline
```mermaid
flowchart LR
  U[Upload] --> VAL[Validate real file type, size, no macros/JS]
  VAL --> PARSE[Parse in worker thread: PDF / CSV / XLSX]
  PARSE --> EXT[Find table + columns; amounts as integer paise]
  EXT --> REC[Check running balances]
  REC --> CAT[Categorise]
  CAT --> REUSE[Recurring]
  REUSE --> DUP[Duplicate check]
  DUP --> PREV[Preview for the user]
  PREV --> APP[Two-step approval]
  APP --> IMP[Idempotent import]
  VAL -.file deleted after reading.-> X[(no file stored)]
```

## 6. Categorisation order
```mermaid
flowchart TD
  R[Row] --> M{User's own earlier choice?}
  M -->|yes| D1[Use it]
  M -->|no| RU{Keyword rule? includes transfer and refund}
  RU -->|yes| D2[Use it]
  RU -->|no| CL{Classifier knows a whole word and score >= 0.7?}
  CL -->|yes| D3[Use it, flag if < 0.85]
  CL -->|no| AI{User consented and quota left?}
  AI -->|yes| G[Gemini sees only redacted description]
  AI -->|no| BL[Leave blank for the user]
  G --> D4[Suggestion flagged AI]
```

## 7. Duplicate detection
```mermaid
flowchart TD
  ROW[Staged row] --> F[Fingerprint: user + date + amount + direction + text + occurrence number]
  F --> L{In ledger already?}
  L -->|same file| EX[exact: unticked]
  L -->|earlier different file| OV[overlap: unticked]
  L -->|no| PR{Very similar row nearby?}
  PR -->|yes| PB[probable: flagged, still ticked]
  PR -->|no| NW[new]
  EX & OV & PB & NW --> UI[Shown to the user]
  UI --> IDX[(Unique index on user + fingerprint is the final guard)]
```

## 8. Approval
See W10 in [workflows.md](workflows.md). The same mechanism protects statement imports and AI reports.

## 9. Anomaly investigation and forecasting
```mermaid
flowchart LR
  subgraph Anomaly
    H[All expenses in a category up to the end date] --> O[Compare each in-period expense with all OTHERS]
    O --> Z[z-score]
    O --> I[IQR fence]
    Z & I --> FL[Flag + evidence + 'not fraud' note]
  end
  subgraph Forecast
    S[Complete months] --> BT[Replay history with 4 methods]
    BT --> BEST[Lowest average miss]
    BEST --> PRJ[Projection + about 80% range + caveats]
  end
```
