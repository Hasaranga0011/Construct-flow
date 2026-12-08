import { cleanMoneyInput, groupMoneyInput } from '@/lib/amount';
import React, { useCallback, useState } from 'react';
import { BoqItemSelect } from './BoqItemSelect';
import { View, Text, useWindowDimensions } from 'react-native';
import { api, clearApiCache } from '@/services/api';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { useAsyncData } from '@/hooks/useAsyncData';
import { Button, Card, EmptyState, ErrorState, FormField, FormModal, InlineNotice, LoadingState, Select } from '@/components/ui';
import { StatusBadge } from '@/components/common/StatusBadge';
import { DateField } from '@/components/common/DateField';
import { formatMoney } from '@/utils/format';
import { validReportDate } from '@/utils/siteWorkflow';
import { notify } from '@/utils/notify';

type Payment = { id: string; description: string; amount: number; due_date: string; status: string; paid_at?: string; evidence?: string; stage_title?: string; stage_progress?: number | null };
type Stage = { id: string; title: string; status?: string; completion_percentage?: number | null };
type Summary = { contract_value: number | null; approved_variations: number; scheduled: number; received: number; outstanding: number; overdue: number; not_yet_scheduled: number | null };
type Variation = { id: string; title: string; description: string; amount: number; status: string };
type Data = { payments: Payment[]; variations: Variation[]; stages?: Stage[]; summary?: Summary };
export function ProjectCommercialPanel({ projectId }: { projectId: string }) {
  const { role } = useAuth();
  const manager = role === 'admin' || role === 'pm';
  const load = useCallback(() => api.getFresh(`/workflow/projects/${projectId}/commercial`) as Promise<Data>, [projectId]);
  const resource = useAsyncData(load);
  const [mode, setMode] = useState<'payment' | 'variation' | 'verify' | null>(null);
  const [selected, setSelected] = useState<Payment | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const { width: screenWidth } = useWindowDimensions();
  const wide = screenWidth >= 768;
  const [amount, setAmount] = useState('');
  // Client payments are agreed as a share of the contract; the PM can type either the % or the amount.
  const [percent, setPercent] = useState('');
  const [date, setDate] = useState('');
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [boqItemId, setBoqItemId] = useState('');
  const [stageId, setStageId] = useState('');
  const open = (kind: 'payment' | 'variation') => {
    setBoqItemId(''); setStageId('');
    setMode(kind); setTitle(''); setDescription(''); setAmount(''); setPercent(''); setDate(''); setError(''); setMessage('');
  };
  // Errors also pop up, so they are seen even when the form is scrolled down.
  const fail = (msg: string) => { setError(msg); notify(mode === 'verify' ? 'Could not verify payment' : 'Check the form', msg); };
  const save = async () => {
    if (busy) return;
    if (mode === 'verify') {
      if (!selected || evidence.trim().length < 10) { fail('Enter a bank transaction reference and the checks you completed (at least 10 characters).'); return; }
    } else {
      const missing: string[] = [];
      if (mode === 'variation' && title.trim().length < 3) missing.push('variation title');
      if (!description.trim()) missing.push(mode === 'payment' ? 'payment description' : 'scope and reason');
      if (!amount.trim() || !Number.isFinite(Number(amount)) || Number(amount) <= 0) missing.push('an amount above zero');
      if (mode === 'payment' && !validReportDate(date)) missing.push('payment due date');
      if (missing.length) { fail(`Please enter: ${missing.join(', ')}.`); return; }
      const left = resource.data?.summary?.not_yet_scheduled;
      if (mode === 'payment' && left !== null && left !== undefined && Number(amount) > Number(left) + 1) {
        fail(`This payment is more than the contract value still unscheduled (${formatMoney(Math.max(Number(left), 0))}). Client payment stages cannot add up to more than 100% of the contract.`);
        return;
      }
    }
    setBusy(true); setError('');
    try {
      if (mode === 'verify') await api.post(`/workflow/payments/${selected!.id}/verify`, { amount: Number(selected!.amount), evidence: evidence.trim() });
      else await api.post(`/workflow/projects/${projectId}/commercial`, { boq_item_id: mode === 'variation' ? boqItemId || undefined : undefined, milestone_id: mode === 'payment' ? stageId || undefined : undefined, kind: mode, description: description.trim(), title: mode === 'variation' ? title.trim() : undefined, amount: Number(amount), due_date: mode === 'payment' ? date : undefined });
      setMessage(mode === 'verify' ? 'Payment verified and recorded as paid.' : mode === 'payment' ? 'Payment added to this project’s schedule.' : 'Variation submitted for the project client’s approval.');
      setMode(null); resource.retry();
    } catch (e) { fail(e instanceof Error ? e.message : 'Unable to save. Please retry.'); }
    finally { setBusy(false); }
  };
  const review = async (row: Variation, approve: boolean) => {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await supabase.rpc('review_variation', { p_id: row.id, p_approve: approve });
      if (result.error) throw result.error;
      clearApiCache(); resource.retry(); setMessage(approve ? 'Variation approved. The project budget has been updated.' : 'Variation rejected.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to review this variation.'); }
    finally { setBusy(false); }
  };
  if (resource.loading && !resource.data) return <LoadingState message="Loading payments and variations…" />;
  if (resource.error && !resource.data) return <ErrorState message={resource.error} onRetry={resource.retry} />;
  const data = resource.data || { payments: [], variations: [] };
  const summary = data.summary;
  const contract = Number(summary?.contract_value || 0);
  const remaining = summary?.not_yet_scheduled ?? null;
  const stages = data.stages || [];
  // Name the payer in every label: staff see what the client owes and has paid; the client sees their own account.
  const isClient = role === 'client';
  const label = isClient
    ? { account: 'Your contract account', received: 'You have paid', outstanding: 'Still to pay', schedule: 'Your payment schedule', scheduleNote: 'What you pay at each stage, and the payments the project manager has confirmed.' }
    : { account: 'Client contract account', received: 'Received from client', outstanding: 'Due from client', schedule: 'Client payment schedule', scheduleNote: 'Amounts the client pays at each stage, and client payments confirmed as received.' };
  return <View>
    <InlineNotice message={message} tone="success" />
    {!mode && <InlineNotice message={error || resource.error || ''} />}
    {summary && <Card>
      <Text className="text-xl font-bold text-brand-text dark:text-white mb-3">{label.account}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
        {[
          { label: 'Contract value', value: summary.contract_value, note: summary.approved_variations ? `incl. ${formatMoney(summary.approved_variations)} approved variations` : '' },
          { label: label.received, value: summary.received, tone: 'text-green-700' },
          { label: label.outstanding, value: summary.outstanding },
          ...(summary.overdue > 0 ? [{ label: 'Overdue', value: summary.overdue, tone: 'text-red-700' }] : []),
          ...(manager && remaining !== null ? [{ label: 'Not yet scheduled', value: remaining, tone: remaining < 0 ? 'text-red-700' : 'text-slate-700' }] : []),
        ].map(item => <View key={item.label} style={{ flexGrow: 1, flexBasis: 150, minWidth: 0 }} className="rounded-xl border border-slate-100 dark:border-slate-800 p-3">
          <Text className="text-xs font-semibold uppercase text-slate-500">{item.label}</Text>
          <Text className={`text-lg font-bold mt-1 ${item.tone || 'text-brand-text dark:text-white'}`}>{item.value === null || item.value === undefined ? '—' : formatMoney(Number(item.value))}</Text>
          {item.note ? <Text className="text-xs text-slate-500 mt-1">{item.note}</Text> : null}
        </View>)}
      </View>
    </Card>}
    <Card>
      <View className="flex-row flex-wrap items-center justify-between gap-3 mb-4">
        <View className="flex-1 min-w-0"><Text className="text-xl font-bold text-brand-text dark:text-white">{label.schedule}</Text><Text className="text-sm text-slate-500 mt-1">{label.scheduleNote}</Text></View>
        {manager && <Button label="Add client payment" size="compact" onPress={() => open('payment')} />}
      </View>
      {!data.payments.length ? <EmptyState title="No client payments scheduled" message={manager ? 'Add the client’s agreed payment stages and due dates.' : 'Your project manager will add the agreed payment stages here.'} icon="wallet-outline" /> : data.payments.map(row => <View key={row.id} className="py-4 border-b border-slate-100 dark:border-slate-800">
        <View className="flex-row flex-wrap items-start justify-between gap-3"><View className="flex-1 min-w-0"><Text className="font-semibold text-brand-text dark:text-white">{row.description}</Text><Text className="text-sm text-slate-500 mt-1">Due {row.due_date || 'Not scheduled'}</Text>{row.stage_title ? <Text className="text-sm text-slate-500 mt-1">Stage: {row.stage_title}{row.stage_progress !== null && row.stage_progress !== undefined ? ` · ${row.stage_progress}% complete` : ''}</Text> : null}</View><StatusBadge status={row.status} /></View>
        <Text className="font-bold text-lg text-brand-text dark:text-white mt-3">{formatMoney(Number(row.amount))}</Text>
        {row.status === 'Paid' && <Text className="text-sm text-green-800 mt-2">Payment verified{row.paid_at ? ` · ${row.paid_at.slice(0, 10)}` : ''}</Text>}
        {manager && ['Pending', 'Overdue'].includes(row.status) && <View className="mt-3 self-start"><Button label="Confirm client payment received" variant="secondary" size="compact" onPress={() => { setSelected(row); setEvidence(''); setError(''); setMode('verify'); }} /></View>}
      </View>)}
    </Card>
    <Card>
      <View className="flex-row flex-wrap items-center justify-between gap-3 mb-4"><View className="flex-1 min-w-0"><Text className="text-xl font-bold text-brand-text dark:text-white">Variations & approvals</Text><Text className="text-sm text-slate-500 mt-1">Scope changes update the budget after client approval.</Text></View>{manager && <Button label="Add variation" size="compact" onPress={() => open('variation')} />}</View>
      {!data.variations.length ? <EmptyState title="No scope changes" message="New variations and the client’s decisions appear here." icon="git-compare-outline" /> : data.variations.map(row => <View key={row.id} className="py-4 border-b border-slate-100 dark:border-slate-800">
        <View className="flex-row flex-wrap justify-between gap-3"><Text className="flex-1 min-w-0 font-semibold text-brand-text dark:text-white">{row.title}</Text><StatusBadge status={row.status} /></View>
        <Text className="text-sm text-slate-600 dark:text-slate-300 mt-2">{row.description}</Text><Text className="font-bold text-lg text-brand-text dark:text-white mt-3">{formatMoney(Number(row.amount))}</Text>
        {role === 'client' && row.status === 'Pending' && <View className="flex-row flex-wrap gap-3 mt-4"><Button label="Approve variation" loading={busy} onPress={() => void review(row, true)} /><Button label="Reject variation" variant="secondary" disabled={busy} onPress={() => void review(row, false)} /></View>}
      </View>)}
      <View className="mt-4 self-start"><Button label="Refresh records" variant="ghost" onPress={resource.retry} disabled={resource.loading} /></View>
    </Card>
    <FormModal visible={!!mode} title={mode === 'verify' ? 'Verify client payment' : mode === 'payment' ? 'Add client payment stage' : 'Add variation'} onClose={() => setMode(null)} onSubmit={() => void save()} submitLabel={mode === 'verify' ? 'Confirm payment received' : mode === 'payment' ? 'Save payment stage' : 'Submit for client approval'} busy={busy} size="lg">
      <InlineNotice message={error} />
      {mode === 'payment' && <View className="gap-2 my-3">
        <Text className="font-semibold text-brand-text dark:text-white">Linked stage (optional)</Text>
        <Select value={stageId} placeholder="No stage (advance or retention)" options={[{ value: '', label: 'No stage (advance or retention)' }, ...stages.map(st => ({ value: st.id, label: `${st.title}${st.completion_percentage !== null && st.completion_percentage !== undefined ? ` · ${st.completion_percentage}% complete` : ''}` }))]}
          onValueChange={id => { setStageId(id); const st = stages.find(x => x.id === id); if (st && !description.trim()) setDescription(`${st.title} completion payment`); }} />
        <Text className="text-xs text-slate-500">Link the payment to the stage that must be finished before the client pays. Leave empty for an advance or retention payment.</Text>
        {contract > 0 && <View className="mt-2" style={{ maxWidth: 360 }}>
          <FormField
            label={`Share of contract (%) of ${formatMoney(contract)}`}
            accessibilityLabel="Share of contract in percent"
            value={percent}
            keyboardType="decimal-pad"
            placeholder="e.g. 15"
            onChangeText={text => {
              const clean = text.replace(/[^0-9.]/g, '');
              setPercent(clean);
              const pct = Number(clean);
              if (clean && Number.isFinite(pct) && pct > 0) {
                setAmount(String(Math.round(contract * pct) / 100));
                if (!description.trim() && !stageId) setDescription(`Advance payment (${clean}%)`);
              }
            }}
          />
        </View>}
        {remaining !== null && <Text className={`text-xs ${remaining <= 0 ? 'text-red-700' : 'text-slate-500'}`}>Not yet scheduled: {formatMoney(remaining)}</Text>}
      </View>}
      {mode === 'variation' && <BoqItemSelect projectId={projectId} value={boqItemId} onChange={(id, row) => { setBoqItemId(id); if (row) { setDescription(row.description); setAmount(String(row.amount || 0)); if (mode === 'variation') setTitle(row.description); } }} />}
      {mode === 'verify' ? <><Text className="font-semibold text-lg text-brand-text dark:text-white mb-4">{selected?.description} · {formatMoney(Number(selected?.amount || 0))}</Text><Text className="text-slate-600 mb-4">Check the bank record and confirm the full scheduled amount before marking it paid.</Text><FormField label="Payment evidence" accessibilityLabel="Payment evidence" value={evidence} onChangeText={setEvidence} multiline style={{ minHeight: 100 }} maxLength={2000} placeholder="Bank transaction reference and verification notes" /></> : <>
        {mode === 'variation' && <FormField label="Variation title" value={title} onChangeText={setTitle} maxLength={200} placeholder="e.g. Additional boundary wall" />}
        <FormField label={mode === 'payment' ? 'Payment description' : 'Scope and reason'} value={description} onChangeText={setDescription} multiline maxLength={2000} style={{ minHeight: 64 }} placeholder={mode === 'payment' ? 'e.g. Foundation stage payment' : 'Describe what changes and why it is required'} />
        {/* Amount and due date side by side on wide screens, stacked on phones. */}
        <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 16 : 0, alignItems: 'flex-start' }}>
          <View style={{ flex: wide ? 1 : undefined, width: wide ? undefined : '100%', minWidth: 0 }}>
            <FormField label="Amount (LKR)" value={groupMoneyInput(amount)} onChangeText={t => { const clean = cleanMoneyInput(t); setAmount(clean); if (mode === 'payment' && contract > 0) setPercent(Number(clean) > 0 ? String(Math.round((Number(clean) / contract) * 10000) / 100) : ''); }} keyboardType="decimal-pad" placeholder="0.00" />
            {Number(amount) > 0 && <Text className={`text-xs -mt-2 mb-4 ${mode === 'payment' && remaining !== null && Number(amount) > remaining + 1 ? 'text-red-700' : 'text-slate-500'}`}>{formatMoney(Number(amount))}{mode === 'payment' && remaining !== null && Number(amount) > remaining + 1 ? ` · more than the ${formatMoney(Math.max(remaining, 0))} still unscheduled` : ''}</Text>}
          </View>
          {mode === 'payment' && <View className="mb-4" style={{ flex: wide ? 1 : undefined, width: wide ? undefined : '100%', minWidth: 0 }}><Text className="font-semibold text-sm text-slate-700 dark:text-slate-200 mb-2">Payment due date</Text><DateField label="Payment due date" value={date} onChange={setDate} /></View>}
        </View>
      </>}
    </FormModal>
  </View>;
}
