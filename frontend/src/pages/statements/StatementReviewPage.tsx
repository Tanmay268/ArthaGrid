import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Check } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
import { PageHeader } from '@/components/ui/page-header';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ErrorState, Spinner } from '@/components/ui/state';
import { useConfirmImport, useEditRow, useImportApproval, useReprocess, useSetSelection, useStatementPreview, useStatementStatus } from '@/api/statements';
import { ALL_CATEGORIES } from '@/lib/categories';
import { errorMessage, formatPaise, humanize } from '@/lib/utils';
import { toast } from '@/store/toastStore';
import type { ImportApproval, StatementRowData } from '@/types/ai';

const STAGE_TEXT: Record<string, string> = { reconciling: 'Checking balances', categorizing: 'Categorising', checking_duplicates: 'Looking for duplicates', preparing_preview: 'Preparing review' };
const FILTERS = [['', 'All'], ['review', 'Needs review'], ['duplicates', 'Duplicates'], ['uncategorized', 'No category']] as const;

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: 'warn' }) {
  return (
    <div className="rounded-md border border-border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`text-lg font-semibold ${tone === 'warn' ? 'text-warning' : ''}`}>{value}</p>
    </div>
  );
}

export function StatementReviewPage() {
  const { id = '' } = useParams();
  const status = useStatementStatus(id);
  const finished = Boolean(status.data?.finished);
  const [filter, setFilter] = useState('');
  const preview = useStatementPreview(id, filter || undefined, finished && status.data?.status !== 'failed');
  const edit = useEditRow(id);
  const selection = useSetSelection(id);
  const reprocess = useReprocess(id);
  const approval = useImportApproval(id);
  const confirm = useConfirmImport(id);
  const [pending, setPending] = useState<ImportApproval | null>(null);

  if (status.isLoading) return <Spinner />;
  if (status.isError || !status.data) return <ErrorState message="Could not load this statement." onRetry={() => status.refetch()} />;
  const st = status.data;

  if (!st.finished) {
    return (
      <div className="mx-auto max-w-xl">
        <PageHeader title="Reading your statement…" description="This usually takes a few seconds." />
        <Card><CardContent className="flex flex-col gap-2 p-4" aria-live="polite">
          {st.stages.length === 0 && <Spinner label="Starting…" />}
          {st.stages.map((s) => <p key={s.name} className="text-sm">{s.status === 'done' ? '✓' : s.status === 'running' ? '…' : '•'} {STAGE_TEXT[s.name] ?? humanize(s.name)}{s.note ? ` — ${s.note}` : ''}</p>)}
        </CardContent></Card>
      </div>
    );
  }

  if (st.status === 'failed') {
    return (
      <div className="mx-auto max-w-xl">
        <PageHeader title="We couldn't read this statement" />
        <ErrorState message={st.errors[0]?.message ?? 'Processing failed. Please try again or use a CSV export.'} />
        <Link to="/statements" className="mt-3 inline-block text-sm underline">Back to statements</Link>
      </div>
    );
  }

  const imported = st.status === 'completed' || st.status === 'partially_completed';
  const sum = preview.data?.summary;
  const rows = preview.data?.rows ?? [];
  const recon = preview.data?.statement.reconciliation;

  const startImport = () => approval.mutate(undefined, { onSuccess: (r) => setPending(r.data), onError: (e) => toast.error(errorMessage(e)) });
  const doImport = () => pending && confirm.mutate(pending.approvalId, {
    onSuccess: (r) => { setPending(null); toast.success(`Imported ${r.data.imported} transaction(s).`); },
    onError: (e) => { setPending(null); toast.error(errorMessage(e)); },
  });

  const rowTone = (r: StatementRowData) => (r.imported ? 'opacity-60' : r.excluded ? 'opacity-50' : '');

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <Link to="/statements" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> Statements</Link>
      <PageHeader
        title={preview.data?.statement.originalFilename ?? 'Statement review'}
        description={imported ? 'This statement has been imported.' : 'Nothing is saved until you confirm the import.'}
        action={!imported && sum && (
          <Button onClick={startImport} disabled={approval.isPending || sum.selected === 0}>
            <Check className="h-4 w-4" /> {approval.isPending ? 'Preparing…' : `Review import (${sum.selected})`}
          </Button>
        )}
      />

      {sum && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Found" value={sum.totalDetected} />
          <Stat label="New and valid" value={sum.validNew} />
          <Stat label="Possible duplicates" value={sum.potentialDuplicates} tone={sum.potentialDuplicates ? 'warn' : undefined} />
          <Stat label="Need your review" value={sum.needReview} tone={sum.needReview ? 'warn' : undefined} />
          <Stat label="Money out (selected)" value={formatPaise(sum.selectedDebitPaise)} />
          <Stat label="Money in (selected)" value={formatPaise(sum.selectedCreditPaise)} />
          <Stat label="No category" value={sum.uncategorized} />
          <Stat label="Already imported" value={sum.alreadyImported} />
        </div>
      )}

      {recon?.status && recon.status !== 'unavailable' && (
        <p className={`rounded-md border p-3 text-sm ${recon.status === 'passed' ? 'border-success/30' : 'border-warning/40'}`}>
          Balance check: {recon.status === 'passed' ? `all ${recon.checked} running balances add up.` : `${recon.mismatches} of ${recon.checked} rows don't add up. Please check the highlighted rows.`}
        </p>
      )}

      {!imported && (
        <div className="flex flex-wrap items-center gap-2">
          {FILTERS.map(([v, label]) => (
            <Button key={v} size="sm" variant={filter === v ? 'default' : 'outline'} onClick={() => setFilter(v)}>{label}</Button>
          ))}
          <span className="flex-1" />
          <Button size="sm" variant="outline" onClick={() => selection.mutate('all_valid')}>Select all valid</Button>
          <Button size="sm" variant="outline" onClick={() => selection.mutate('none')}>Select none</Button>
          <Button size="sm" variant="ghost" disabled={reprocess.isPending} onClick={() => reprocess.mutate(Boolean(preview.data?.statement.aiConsent?.given))}>Re-check</Button>
        </div>
      )}

      {preview.isLoading && <Spinner />}
      {preview.isError && <ErrorState message="Could not load the rows." onRetry={() => preview.refetch()} />}
      {rows.length > 0 && (
        <Card><CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead className="w-8">Import</TableHead><TableHead>Date</TableHead><TableHead>Description</TableHead>
              <TableHead className="text-right">Amount</TableHead><TableHead>Category</TableHead><TableHead>Notes</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r._id} className={rowTone(r)}>
                  <TableCell>
                    <input type="checkbox" aria-label={`Import row ${r.index}`} checked={r.selected && !r.excluded} disabled={imported || r.imported || !r.direction}
                      onChange={(e) => edit.mutate({ rowId: r._id, patch: { selected: e.target.checked } })} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{r.transactionDate ?? '—'}</TableCell>
                  <TableCell className="max-w-[16rem] truncate" title={r.description}>{r.description}</TableCell>
                  <TableCell className={`whitespace-nowrap text-right ${r.direction === 'credit' ? 'text-success' : ''}`}>
                    {r.direction === 'credit' ? '+' : r.direction === 'debit' ? '−' : ''}{formatPaise(r.amountPaise)}
                  </TableCell>
                  <TableCell>
                    <select aria-label={`Category for row ${r.index}`} className="max-w-[9rem] rounded-md border border-border bg-background px-2 py-1 text-xs" value={r.category ?? ''}
                      disabled={imported || r.imported}
                      onChange={(e) => e.target.value && edit.mutate({ rowId: r._id, patch: { category: e.target.value } })}>
                      <option value="">Choose…</option>
                      {ALL_CATEGORIES.map((c) => <option key={c} value={c}>{humanize(c)}</option>)}
                    </select>
                    {r.categorySource === 'gemini' && <Badge className="ml-1">AI</Badge>}
                  </TableCell>
                  <TableCell className="space-x-1">
                    {r.entryType === 'transfer' && <Badge>Transfer</Badge>}
                    {r.entryType === 'refund' && <Badge>Refund</Badge>}
                    {r.duplicateStatus !== 'new' && <Badge variant="warning" title={r.duplicateReason ?? ''}>{r.duplicateStatus === 'probable' ? 'Maybe duplicate' : 'Duplicate'}</Badge>}
                    {r.needsReview && r.duplicateStatus === 'new' && <Badge variant="warning" title={r.reviewReasons.join(', ')}>Check</Badge>}
                    {r.imported && <Badge variant="success">Imported</Badge>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent></Card>
      )}

      <Dialog open={Boolean(pending)} onClose={() => setPending(null)} title="Confirm import" description="Only exactly these rows will be added. The approval expires in 15 minutes.">
        {pending && (
          <div className="flex flex-col gap-3 text-sm">
            <ul className="space-y-1">
              <li>Transactions to add: <b>{pending.summary.willCreate}</b></li>
              <li>Money out: <b>{formatPaise(pending.summary.debitPaise)}</b> · Money in: <b>{formatPaise(pending.summary.creditPaise)}</b></li>
              {pending.summary.uncategorized > 0 && <li className="text-warning">{pending.summary.uncategorized} without a category</li>}
              {pending.summary.overridingDuplicates > 0 && <li className="text-warning">{pending.summary.overridingDuplicates} flagged as possible duplicates are ticked</li>}
              <li className="text-muted-foreground">{pending.summary.notImported} row(s) will not be imported.</li>
            </ul>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setPending(null)} disabled={confirm.isPending}>Cancel</Button>
              <Button onClick={doImport} disabled={confirm.isPending}>{confirm.isPending ? 'Importing…' : 'Import now'}</Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
