import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { ImportApproval, ImportResult, ReviewSummary, StatementPreview, StatementStatusInfo, StatementSummaryItem } from '@/types/ai';

interface Paged<T> { success: boolean; items: T[]; pagination: { total: number; page: number; limit: number; pages: number } }
interface Env<T> { success: boolean; data: T }

export function useStatements() {
  return useQuery({ queryKey: ['statements'], queryFn: () => api.get<Paged<StatementSummaryItem>>('/api/v1/statements') });
}

export function useUploadStatement() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ file, aiConsent }: { file: File; aiConsent: boolean }) => {
      const form = new FormData();
      form.append('file', file);
      form.append('aiConsent', String(aiConsent));
      return api.upload<Env<{ id: string; status: string }> & { warning?: string }>('/api/v1/statements/upload', form);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['statements'] }),
  });
}

// Polls the real processing status until the server says it is finished.
export function useStatementStatus(id: string) {
  return useQuery({
    queryKey: ['statement-status', id],
    queryFn: () => api.get<Env<StatementStatusInfo>>(`/api/v1/statements/${id}/status`),
    select: (r) => r.data,
    refetchInterval: (q) => (q.state.data?.data.finished ? false : 1500),
  });
}

export function useStatementPreview(id: string, filter: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['statement-preview', id, filter],
    queryFn: () => api.get<Env<StatementPreview>>(`/api/v1/statements/${id}/preview?limit=200${filter ? `&filter=${filter}` : ''}`),
    select: (r) => r.data,
    enabled,
  });
}

const useRefresh = (id: string) => {
  const qc = useQueryClient();
  return () => { qc.invalidateQueries({ queryKey: ['statement-preview', id] }); qc.invalidateQueries({ queryKey: ['statements'] }); };
};

export function useEditRow(id: string) {
  const refresh = useRefresh(id);
  return useMutation({
    mutationFn: ({ rowId, patch }: { rowId: string; patch: Record<string, unknown> }) => api.patch<Env<unknown>>(`/api/v1/statements/${id}/rows/${rowId}`, patch),
    onSuccess: refresh,
  });
}
export function useSetSelection(id: string) {
  const refresh = useRefresh(id);
  return useMutation({ mutationFn: (mode: 'all_valid' | 'none') => api.patch<Env<ReviewSummary>>(`/api/v1/statements/${id}/selection`, { mode }), onSuccess: refresh });
}
export function useReprocess(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (aiConsent: boolean) => api.post<Env<ReviewSummary>>(`/api/v1/statements/${id}/reprocess`, { aiConsent }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['statement-preview', id] }); qc.invalidateQueries({ queryKey: ['statement-status', id] }); },
  });
}
export function useImportApproval(id: string) {
  return useMutation({ mutationFn: () => api.post<Env<ImportApproval>>(`/api/v1/statements/${id}/import-approval`) });
}
export function useConfirmImport(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (approvalId: string) => api.post<Env<ImportResult>>(`/api/v1/statements/${id}/confirm-import`, { approvalId }),
    onSuccess: () => {
      // New transactions exist now: every number in the app may have changed.
      qc.invalidateQueries();
    },
  });
}
export function useDeleteStatement() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => api.delete<Env<unknown>>(`/api/v1/statements/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['statements'] }) });
}
