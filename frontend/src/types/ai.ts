// Shapes returned by the statement and AI Analyst endpoints.

export type StatementStatus =
  | 'uploaded' | 'validating' | 'extracting' | 'categorizing' | 'reviewing'
  | 'awaiting_confirmation' | 'importing' | 'completed' | 'partially_completed' | 'failed' | 'cancelled';

export interface StatementSummaryItem {
  _id: string;
  originalFilename: string;
  fileType: 'pdf' | 'csv' | 'xlsx';
  bankName: string | null;
  processingStatus: StatementStatus;
  totalRecordsDetected: number;
  totalRecordsImported: number;
  duplicateCount: number;
  createdAt: string;
}

export interface StageInfo { name: string; status: 'running' | 'done' | 'skipped' | 'failed'; note?: string }

export interface StatementStatusInfo {
  id: string;
  status: StatementStatus;
  stages: StageInfo[];
  errors: { code: string; message: string }[];
  totalRecordsDetected: number;
  finished: boolean;
}

export interface StatementRowData {
  _id: string;
  index: number;
  transactionDate: string | null;
  description: string;
  direction: 'debit' | 'credit' | null;
  amountPaise: number | null;
  category: string | null;
  categorySource: string | null;
  entryType: 'income' | 'expense' | 'transfer' | 'refund' | null;
  duplicateStatus: 'new' | 'exact' | 'probable' | 'overlap';
  duplicateReason: string | null;
  needsReview: boolean;
  reviewReasons: string[];
  selected: boolean;
  excluded: boolean;
  imported: boolean;
}

export interface ReviewSummary {
  totalDetected: number;
  validNew: number;
  potentialDuplicates: number;
  needReview: number;
  uncategorized: number;
  selected: number;
  excluded: number;
  alreadyImported: number;
  totalDebitPaise: number;
  totalCreditPaise: number;
  selectedDebitPaise: number;
  selectedCreditPaise: number;
}

export interface StatementPreview {
  statement: StatementSummaryItem & {
    reconciliation?: { status: string | null; checked: number; mismatches: number; notes: string[] };
    aiConsent?: { given: boolean };
    importSummary?: { imported: number; skipped: { index: number; reason: string }[] } | null;
  };
  rows: StatementRowData[];
  pagination: { total: number; page: number; limit: number; pages: number };
  summary: ReviewSummary;
}

export interface ImportApproval {
  approvalId: string;
  expiresAt: string;
  summary: { willCreate: number; debitPaise: number; creditPaise: number; uncategorized: number; overridingDuplicates: number; transfers: number; refunds: number; notImported: number };
}

export interface ImportResult { status: string; imported: number; skipped: { index: number; reason: string }[] }

export interface ExecutionStep {
  type: 'route' | 'agent' | 'tool' | 'llm' | 'fallback' | 'guard';
  name?: string;
  agent?: string;
  status: 'ok' | 'error' | 'skipped';
  args?: Record<string, unknown>;
  note?: string;
  durationMs?: number;
}

export interface AgentExecutionData {
  _id: string;
  status: 'running' | 'completed' | 'failed';
  intent?: string;
  agents: string[];
  mode: 'ai' | 'deterministic';
  fallbackReason: string | null;
  llmCalls: number;
  toolCalls: number;
  tokens: { input: number; output: number };
  steps: ExecutionStep[];
  durationMs?: number;
}

export interface ChatResult {
  conversationId: string;
  executionId: string;
  answer: string;
  mode: 'ai' | 'deterministic';
  intent: string;
  agents: string[];
  fallbackReason: string | null;
  pendingApproval: { kind: string; approvalId: string; reportId: string } | null;
  data: { tool: string; result: Record<string, unknown> }[];
  warnings: string[];
}

export interface AiStatus { aiEnabled: boolean; provider: string | null; reason: string | null; quotaCooldown: boolean }

export interface ReportListItem { _id: string; title: string; reportType: string; periodStart: string; periodEnd: string; createdAt: string }

export interface ReportContent {
  title: string;
  period: { startDate: string; endDate: string };
  overview: { totalIncome: number; totalExpenses: number; netBalance: number; transactionCount: number };
  observations: { text: string }[];
  recommendations: { text: string }[];
  dataLimitations: string[];
}
export interface ReportDetail extends ReportListItem { status: 'pending_approval' | 'saved'; content: ReportContent }
