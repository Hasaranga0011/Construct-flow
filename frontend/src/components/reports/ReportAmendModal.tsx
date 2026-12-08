import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { FormField, FormModal, InlineNotice } from '@/components/ui';
import { api, clearApiCache } from '@/services/api';
import { amendFormErrors, amendFormFrom, type AmendableReport, type AmendForm } from '@/utils/reportAmend';

type Props = {
  report: (AmendableReport & { id: string }) | null;
  onClose: () => void;
  onSaved: () => void;
};

/**
 * Correct a submitted daily report. The old and new text, the reason and who changed it are kept.
 * Materials and milestone progress already changed stock and progress, so they are corrected at their source.
 */
export function ReportAmendModal({ report, onClose, onSaved }: Props) {
  const [form, setForm] = useState<AmendForm>({ work_completed: '', workers: '', blockers: '', reason: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (report) { setForm(amendFormFrom(report)); setError(''); }
  }, [report]);

  const set = (key: keyof AmendForm) => (value: string) => { setForm(prev => ({ ...prev, [key]: value })); setError(''); };

  const save = async () => {
    if (!report || busy) return;
    const problems = amendFormErrors(report, form);
    if (problems.length) { setError(problems.join(' ')); return; }
    setBusy(true);
    try {
      await api.patch(`/site-reports/${report.id}`, {
        work_completed: form.work_completed.trim(),
        workers_present_count: form.workers.trim() === '' ? null : Number(form.workers),
        blockers: form.blockers.trim() || null,
        reason: form.reason.trim(),
      });
      clearApiCache();
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to correct the report. Please retry.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormModal visible={!!report} title="Correct site report" onClose={onClose} onSubmit={() => void save()} submitLabel="Save correction" busy={busy} size="lg">
      <InlineNotice message={error} />
      <Text className="text-sm text-slate-600 dark:text-slate-300 mb-4">
        Report for {report ? String(report.date).slice(0, 10) : ''}. The original text and your reason are kept in the report history.
      </Text>
      <FormField label="Work completed" accessibilityLabel="Work completed" value={form.work_completed} onChangeText={set('work_completed')} multiline maxLength={5000} style={{ minHeight: 80 }} />
      <FormField label="Workers present" accessibilityLabel="Workers present" value={form.workers} onChangeText={v => set('workers')(v.replace(/[^0-9]/g, ''))} keyboardType="number-pad" placeholder="e.g. 2" />
      <FormField label="Blockers / issues (optional)" accessibilityLabel="Blockers" value={form.blockers} onChangeText={set('blockers')} multiline maxLength={2000} style={{ minHeight: 56 }} placeholder="Leave empty if there were none" />
      <FormField label="Reason for the correction" accessibilityLabel="Reason for the correction" value={form.reason} onChangeText={set('reason')} maxLength={500} placeholder="e.g. Spelling mistake and wrong worker count" />
      <View className="bg-slate-50 dark:bg-slate-800 rounded-lg p-3 mt-1">
        <Text className="text-xs text-slate-600 dark:text-slate-300">
          Materials used and milestone progress cannot be changed here, because they have already updated stock and progress. Correct stock with a stock adjustment and progress on the Milestones page.
        </Text>
      </View>
    </FormModal>
  );
}
