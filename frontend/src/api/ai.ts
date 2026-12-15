import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { AgentExecutionData, AiStatus, ChatResult, ReportDetail, ReportListItem } from '@/types/ai';

interface Env<T> { success: boolean; data: T }
interface Paged<T> { success: boolean; items: T[] }

export const useAiStatus = () => useQuery({ queryKey: ['ai-status'], queryFn: () => api.get<Env<AiStatus>>('/api/v1/ai/status'), select: (r) => r.data, staleTime: 30_000 });

export function useChat() {
  return useMutation({
    mutationFn: (input: { message: string; conversationId?: string; aiConsent: boolean }) => api.post<Env<ChatResult>>('/api/v1/ai/chat', input),
  });
}

export const useExecution = (id: string | null) =>
  useQuery({ queryKey: ['execution', id], enabled: Boolean(id), queryFn: () => api.get<Env<AgentExecutionData>>(`/api/v1/ai/executions/${id}`), select: (r) => r.data });

export function useDecideApproval() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ approvalId, decision }: { approvalId: string; decision: 'approve' | 'reject' }) => api.post<Env<{ status: string }>>(`/api/v1/ai/approvals/${approvalId}`, { decision }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reports'] }),
  });
}

export const useReports = () => useQuery({ queryKey: ['reports'], queryFn: () => api.get<Paged<ReportListItem>>('/api/v1/ai/reports') });
export const useReport = (id: string | null) => useQuery({ queryKey: ['report', id], enabled: Boolean(id), queryFn: () => api.get<Env<ReportDetail>>(`/api/v1/ai/reports/${id}`), select: (r) => r.data });
export function useDeleteReport() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => api.delete<Env<unknown>>(`/api/v1/ai/reports/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['reports'] }) });
}
