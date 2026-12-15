import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileUp, ShieldCheck, Trash2 } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/page-header';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState, ErrorState, Spinner } from '@/components/ui/state';
import { useDeleteStatement, useStatements, useUploadStatement } from '@/api/statements';
import { errorMessage, formatDate } from '@/lib/utils';
import { toast } from '@/store/toastStore';
import { useAuthStore } from '@/store/authStore';
import type { StatementStatus } from '@/types/ai';

const STATUS_TEXT: Record<StatementStatus, string> = {
  uploaded: 'Uploaded', validating: 'Checking file', extracting: 'Reading', categorizing: 'Categorising', reviewing: 'Preparing review',
  awaiting_confirmation: 'Ready to review', importing: 'Importing', completed: 'Imported', partially_completed: 'Partly imported', failed: 'Failed', cancelled: 'Cancelled',
};
const variantFor = (s: StatementStatus) => (s === 'completed' ? 'success' : s === 'failed' ? 'destructive' : s === 'partially_completed' || s === 'awaiting_confirmation' ? 'warning' : 'default');

export function StatementsPage() {
  const { data, isLoading, isError, refetch } = useStatements();
  const upload = useUploadStatement();
  const del = useDeleteStatement();
  const isDemo = useAuthStore((s) => s.user?.isDemo);
  const [consent, setConsent] = useState(false);
  const [toDelete, setToDelete] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const onPick = (file?: File) => {
    if (!file) return;
    upload.mutate({ file, aiConsent: consent }, {
      onSuccess: (r) => { toast.success(r.warning ?? 'Upload received. Reading your statement…'); },
      onError: (e) => toast.error(errorMessage(e, 'Upload failed.')),
    });
    if (input.current) input.current.value = '';
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <PageHeader title="Bank statements" description="Upload a PDF, CSV or Excel statement, review what was found, and import only what you approve." />

      <Card>
        <CardContent className="flex flex-col gap-3 p-4">
          <div className="flex items-start gap-2 text-sm text-muted-foreground">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            <p>The file is deleted from our server as soon as it has been read. Nothing is added to your records until you confirm.</p>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>Allow AI (Gemini) to suggest categories for rows we can't categorise. Only short, redacted descriptions are sent, never amounts, balances or account numbers.</span>
          </label>
          <div>
            <input ref={input} type="file" accept=".pdf,.csv,.xlsx" className="sr-only" id="stmt-file" onChange={(e) => onPick(e.target.files?.[0])} />
            <Button onClick={() => input.current?.click()} disabled={upload.isPending || isDemo}>
              <FileUp className="h-4 w-4" /> {upload.isPending ? 'Uploading…' : 'Upload statement'}
            </Button>
            {isDemo && <p className="mt-2 text-xs text-muted-foreground">Uploading is turned off on the shared demo account.</p>}
          </div>
        </CardContent>
      </Card>

      {isLoading && <Spinner />}
      {isError && <ErrorState message="Could not load your statements." onRetry={refetch} />}
      {data && data.items.length === 0 && <EmptyState message="No statements yet. Upload one to get started." />}
      {data && data.items.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <ul className="divide-y divide-border">
              {data.items.map((s) => (
                <li key={s._id} className="flex items-center gap-3 p-3">
                  <Link to={`/statements/${s._id}`} className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{s.originalFilename}</p>
                    <p className="text-xs text-muted-foreground">
                      {s.fileType.toUpperCase()} · {formatDate(s.createdAt)} · {s.totalRecordsDetected} found{s.totalRecordsImported ? ` · ${s.totalRecordsImported} imported` : ''}
                    </p>
                  </Link>
                  <Badge variant={variantFor(s.processingStatus)}>{STATUS_TEXT[s.processingStatus]}</Badge>
                  <Button variant="ghost" size="icon" aria-label={`Delete ${s.originalFilename}`} onClick={() => setToDelete(s._id)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={Boolean(toDelete)} onClose={() => setToDelete(null)} pending={del.isPending}
        title="Delete this statement?" description="Transactions you already imported stay in your records."
        onConfirm={() => toDelete && del.mutate(toDelete, { onSuccess: () => setToDelete(null), onError: (e) => toast.error(errorMessage(e)) })}
      />
    </div>
  );
}
