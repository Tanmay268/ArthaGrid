import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, ChevronDown, ChevronRight, Send, Sparkles } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { ApiError } from '@/lib/api';
import { useAiStatus, useChat, useDecideApproval, useExecution } from '@/api/ai';
import { errorMessage, humanize } from '@/lib/utils';
import { toast } from '@/store/toastStore';
import type { ChatResult } from '@/types/ai';

const SUGGESTIONS = [
  'How much did I spend last month?',
  'Why did my expenses change compared to the month before?',
  'Any unusual expenses in the last 3 months?',
  'Forecast my spending for the next 3 months',
  'Make a financial report for last month',
];

interface Turn { question: string; result?: ChatResult; error?: string }

function Trace({ executionId }: { executionId: string }) {
  const { data, isLoading } = useExecution(executionId);
  if (isLoading || !data) return <p className="text-xs text-muted-foreground">Loading…</p>;
  return (
    <div className="mt-2 rounded-md border border-border p-3 text-xs">
      <p className="mb-2 text-muted-foreground">
        {data.mode === 'ai' ? 'Gemini explained the results' : 'Answer built directly from your data'} · {data.toolCalls} tool call(s) · {data.llmCalls} AI call(s) · {data.durationMs ?? 0} ms
        {data.fallbackReason ? ` · reason: ${humanize(data.fallbackReason)}` : ''}
      </p>
      <ol className="space-y-1">
        {data.steps.map((s, i) => (
          <li key={i} className="flex gap-2">
            <span className={s.status === 'ok' ? 'text-success' : s.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}>{s.status === 'ok' ? '✓' : s.status === 'error' ? '✗' : '–'}</span>
            <span><b>{humanize(s.type)}</b>{s.name ? `: ${humanize(s.name)}` : ''}{s.agent ? ` (${humanize(s.agent)} agent)` : ''}{s.durationMs !== undefined ? ` · ${s.durationMs} ms` : ''}{s.note ? ` — ${s.note}` : ''}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Approval({ result }: { result: ChatResult }) {
  const decide = useDecideApproval();
  const [done, setDone] = useState<string | null>(null);
  if (!result.pendingApproval) return null;
  if (done) return <p className="mt-2 text-sm text-muted-foreground">{done === 'saved' ? <>Report saved. <Link className="underline" to="/reports">View reports</Link></> : 'Draft discarded.'}</p>;
  const act = (decision: 'approve' | 'reject') =>
    decide.mutate({ approvalId: result.pendingApproval!.approvalId, decision }, {
      onSuccess: (r) => setDone(r.data.status), onError: (e) => toast.error(errorMessage(e)),
    });
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm">
      <span className="flex-1">The assistant prepared a report draft. It is only saved if you approve.</span>
      <Button size="sm" onClick={() => act('approve')} disabled={decide.isPending}>Approve and save</Button>
      <Button size="sm" variant="outline" onClick={() => act('reject')} disabled={decide.isPending}>Discard</Button>
    </div>
  );
}

function Answer({ result }: { result: ChatResult }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="max-w-[94%] self-start">
      <div className="rounded-2xl rounded-bl-sm bg-muted px-3.5 py-2 text-sm">
        <p className="whitespace-pre-line">{result.answer}</p>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <Badge variant={result.mode === 'ai' ? 'success' : 'default'}>{result.mode === 'ai' ? 'AI explained' : 'From your data'}</Badge>
        {result.agents.filter((a) => a !== 'supervisor').map((a) => <Badge key={a} variant="outline">{humanize(a)} agent</Badge>)}
        <button className="inline-flex items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />} How was this answered?
        </button>
      </div>
      {result.warnings.map((w) => <p key={w} className="mt-1 text-xs text-muted-foreground">{w}</p>)}
      {open && <Trace executionId={result.executionId} />}
      <Approval result={result} />
    </div>
  );
}

export function AnalystPage() {
  const [text, setText] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [consent, setConsent] = useState(() => localStorage.getItem('ai-consent') === '1');
  const status = useAiStatus();
  const chat = useChat();
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [turns]);
  useEffect(() => { localStorage.setItem('ai-consent', consent ? '1' : '0'); }, [consent]);

  const aiOn = status.data?.aiEnabled;
  const submit = (q: string) => {
    const message = q.trim();
    if (message.length < 2 || chat.isPending) return;
    setText('');
    setTurns((t) => [...t, { question: message }]);
    chat.mutate({ message, conversationId, aiConsent: consent && Boolean(aiOn) }, {
      onSuccess: (r) => {
        setConversationId(r.data.conversationId);
        setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, result: r.data } : x)));
      },
      onError: (e) => {
        const msg = e instanceof ApiError && e.status === 429 ? 'You have used a lot of requests. Please try again later.' : errorMessage(e);
        setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, error: msg } : x)));
      },
    });
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <PageHeader title="AI Analyst" description="Ask about your money. Every figure is calculated by ArthaGrid, never by the AI." />

      <label className="flex items-start gap-2 rounded-md border border-border p-3 text-sm">
        <input type="checkbox" className="mt-1" checked={consent && Boolean(aiOn)} disabled={!aiOn} onChange={(e) => setConsent(e.target.checked)} />
        <span>
          Allow AI (Gemini) to explain results in plain language. It sees totals, categories and dates, but never transaction descriptions or merchants.
          {!aiOn && <span className="block text-muted-foreground">AI is not set up on this server, so answers are built directly from your data.</span>}
          {aiOn && status.data?.quotaCooldown && <span className="block text-muted-foreground">The free AI quota is used up for now; answers will come straight from your data.</span>}
        </span>
      </label>

      <Card>
        <CardContent className="flex min-h-[320px] flex-col gap-4 p-4">
          {turns.length === 0 && (
            <div className="flex flex-1 flex-col items-start justify-center gap-2">
              <span className="mb-1 flex items-center gap-1.5 text-sm text-muted-foreground"><Sparkles className="h-4 w-4" /> Try asking:</span>
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => submit(s)} className="rounded-full border border-border px-3 py-1.5 text-left text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">{s}</button>
              ))}
            </div>
          )}
          <ul className="flex flex-col gap-4" aria-live="polite">
            {turns.map((t, i) => (
              <li key={i} className="flex flex-col gap-2">
                <p className="max-w-[85%] self-end rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm text-primary-foreground">{t.question}</p>
                {t.result && <Answer result={t.result} />}
                {!t.result && !t.error && <p className="flex items-center gap-1.5 self-start rounded-2xl rounded-bl-sm bg-muted px-3.5 py-2 text-sm text-muted-foreground" role="status"><Bot className="h-4 w-4" /> Working on it…</p>}
                {t.error && <p role="alert" className="text-sm text-destructive">{t.error}</p>}
              </li>
            ))}
          </ul>
          <div ref={endRef} />
        </CardContent>
      </Card>

      <form onSubmit={(e) => { e.preventDefault(); submit(text); }} className="sticky bottom-3 flex gap-2 rounded-xl border border-border bg-card p-2 shadow-sm">
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask about your spending…" maxLength={1000} aria-label="Your question" className="border-0 shadow-none focus-visible:ring-0" />
        <Button type="submit" disabled={chat.isPending || text.trim().length < 2} aria-label="Send"><Send className="h-4 w-4" /><span className="hidden sm:inline">Ask</span></Button>
      </form>
      <p className="text-center text-xs text-muted-foreground">General information, not financial advice. Unusual means different from your usual, not wrong.</p>
    </div>
  );
}
