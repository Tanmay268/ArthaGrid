import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { EmptyState, ErrorState, Spinner } from '@/components/ui/state';
import { useDeleteReport, useReport, useReports } from '@/api/ai';
import { errorMessage, formatCurrency, formatDate } from '@/lib/utils';
import { toast } from '@/store/toastStore';

function ReportView({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, isLoading } = useReport(id);
  return (
    <Dialog open onClose={onClose} title={data?.title ?? 'Report'} description={data ? `${data.content.period.startDate} to ${data.content.period.endDate}` : undefined}>
      {isLoading || !data ? <Spinner /> : (
        <div className="flex flex-col gap-3 text-sm">
          <ul className="space-y-1">
            <li>Income: <b>{formatCurrency(data.content.overview.totalIncome)}</b></li>
            <li>Expenses: <b>{formatCurrency(data.content.overview.totalExpenses)}</b></li>
            <li>Net: <b>{formatCurrency(data.content.overview.netBalance)}</b></li>
            <li>Transactions: {data.content.overview.transactionCount}</li>
          </ul>
          {data.content.observations.length > 0 && <div><p className="font-medium">What we noticed</p><ul className="list-disc pl-5">{data.content.observations.map((o) => <li key={o.text}>{o.text}</li>)}</ul></div>}
          {data.content.recommendations.length > 0 && <div><p className="font-medium">Ideas</p><ul className="list-disc pl-5">{data.content.recommendations.map((o) => <li key={o.text}>{o.text}</li>)}</ul></div>}
          <div><p className="font-medium">Limits of this report</p><ul className="list-disc pl-5 text-muted-foreground">{data.content.dataLimitations.map((o) => <li key={o}>{o}</li>)}</ul></div>
        </div>
      )}
    </Dialog>
  );
}

export function ReportsPage() {
  const { data, isLoading, isError, refetch } = useReports();
  const del = useDeleteReport();
  const [view, setView] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<string | null>(null);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <PageHeader title="Saved reports" description="Reports you approved from the AI Analyst. The numbers were calculated by ArthaGrid at the time." />
      {isLoading && <Spinner />}
      {isError && <ErrorState message="Could not load reports." onRetry={refetch} />}
      {data && data.items.length === 0 && <EmptyState message='No saved reports yet. Ask the AI Analyst: "Make a financial report for last month and save it".' />}
      {data && data.items.length > 0 && (
        <Card><CardContent className="p-0"><ul className="divide-y divide-border">
          {data.items.map((r) => (
            <li key={r._id} className="flex items-center gap-3 p-3">
              <button className="min-w-0 flex-1 text-left" onClick={() => setView(r._id)}>
                <p className="truncate text-sm font-medium">{r.title}</p>
                <p className="text-xs text-muted-foreground">{r.periodStart} to {r.periodEnd} · saved {formatDate(r.createdAt)}</p>
              </button>
              <Button variant="ghost" size="icon" aria-label={`Delete ${r.title}`} onClick={() => setToDelete(r._id)}><Trash2 className="h-4 w-4" /></Button>
            </li>
          ))}
        </ul></CardContent></Card>
      )}
      {view && <ReportView id={view} onClose={() => setView(null)} />}
      <ConfirmDialog open={Boolean(toDelete)} onClose={() => setToDelete(null)} pending={del.isPending} title="Delete this report?" description="This cannot be undone."
        onConfirm={() => toDelete && del.mutate(toDelete, { onSuccess: () => setToDelete(null), onError: (e) => toast.error(errorMessage(e)) })} />
    </div>
  );
}
