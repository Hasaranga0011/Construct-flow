import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { SearchInput } from '@/components/common/SearchInput';
import { useFocusEffect, useRouter } from 'expo-router';
import { TopNav } from '@/components/common/TopNav';
import { supabase } from '@/lib/supabase';
import { loadLiveProjects } from '@/services/dashboardData';
import { assignedWorkers } from '@/services/siteData';
import { todayKey } from '@/services/workerData';
import { AutoFitText } from '@/components/common/AutoFitText';
import { useResponsive } from '@/hooks/useResponsive';
import { formatHoursMinutes, formatMinutes, sumOvertimeMinutes } from '@/utils/format';

type SheetRow = {
  key: string;
  workerName: string;
  projectName: string;
  record: any | null;
  state: 'On site' | 'Checked out' | 'Not checked in';
};

const STATE_STYLE: Record<SheetRow['state'], { bg: string; text: string }> = {
  'On site': { bg: 'bg-emerald-50 border-emerald-200', text: 'text-emerald-700' },
  'Checked out': { bg: 'bg-blue-50 border-blue-200', text: 'text-blue-700' },
  'Not checked in': { bg: 'bg-gray-100 border-gray-200', text: 'text-gray-600' },
};

/**
 * Daily attendance sheet for a project manager's live projects: every assigned worker, whether they
 * are on site, have checked out or have not come in today (Sri Lanka date).
 */
export default function PMLabourScreen() {
  const router = useRouter();
  const { isMobile } = useResponsive();
  const [rows, setRows] = useState<SheetRow[]>([]);
  const [stats, setStats] = useState({ workers: 0, present: 0, checkedIn: 0, sites: 0, overtime: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const today = todayKey();

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Please sign in again.');
      // Live projects only: archived, completed and test projects have no daily attendance.
      const projects = await loadLiveProjects(session.user.id);
      if (!projects.length) { setRows([]); setStats({ workers: 0, present: 0, checkedIn: 0, sites: 0, overtime: 0 }); return; }
      const ids = projects.map(p => p.id);
      const projectName = new Map(projects.map(p => [p.id, p.name]));

      // Attendance is recorded against a site; each project has its own site record.
      const [workersList, sites] = await Promise.all([
        assignedWorkers(ids),
        supabase.from('sites').select('id, project_id').in('project_id', ids),
      ]);
      if (sites.error) throw sites.error;
      const siteProject = new Map((sites.data || []).map(s => [s.id, s.project_id as string]));
      const attendance = siteProject.size
        ? await supabase.from('attendance').select('*').in('site_id', [...siteProject.keys()]).eq('date', today).order('check_in_time', { ascending: false })
        : { data: [], error: null };
      if (attendance.error) throw attendance.error;
      const records = attendance.data || [];

      const sheet: SheetRow[] = [];
      const seen = new Set<string>();
      for (const w of workersList) {
        const key = `${w.project_id}:${w.workerRecordId || w.worker_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const record = records.find(a => a.worker_id === w.workerRecordId && siteProject.get(String(a.site_id)) === w.project_id) || null;
        sheet.push({
          key,
          workerName: w.profiles?.full_name || 'Worker',
          projectName: projectName.get(String(w.project_id)) || 'Project',
          record,
          state: !record?.check_in_time ? 'Not checked in' : record.check_out_time ? 'Checked out' : 'On site',
        });
      }
      // Anyone who checked in without being on the assigned list still appears.
      for (const a of records) {
        if (sheet.some(r => r.record?.id === a.id)) continue;
        const w = workersList.find(x => x.workerRecordId === a.worker_id);
        sheet.push({
          key: `extra:${a.id}`,
          workerName: w?.profiles?.full_name || 'Worker',
          projectName: projectName.get(siteProject.get(a.site_id) || '') || 'Project',
          record: a,
          state: !a.check_in_time ? 'Not checked in' : a.check_out_time ? 'Checked out' : 'On site',
        });
      }
      const order = { 'On site': 0, 'Checked out': 1, 'Not checked in': 2 } as const;
      sheet.sort((x, y) => order[x.state] - order[y.state] || x.projectName.localeCompare(y.projectName) || x.workerName.localeCompare(y.workerName));

      setRows(sheet);
      setStats({
        workers: new Set(workersList.map(w => w.workerRecordId || w.worker_id)).size,
        present: sheet.filter(r => r.state === 'On site').length,
        checkedIn: sheet.filter(r => r.state !== 'Not checked in').length,
        sites: projects.length,
        overtime: sumOvertimeMinutes(records),
      });
    } catch (e: any) { setError(e.message || 'Unable to load attendance.'); }
    finally { setLoading(false); }
  }, [today]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const visible = useMemo(() => rows.filter(r => `${r.workerName} ${r.projectName}`.toLowerCase().includes(search.toLowerCase())), [rows, search]);
  const time = (value: string | null) => value ? new Date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '—';
  const prettyToday = new Date(`${today}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
  const cards: [string, string | number, string][] = [
    ['Assigned Workers', stats.workers, `across ${stats.sites} live ${stats.sites === 1 ? 'project' : 'projects'}`],
    ['On Site Now', stats.present, 'checked in, not yet out'],
    ['Came In Today', `${stats.checkedIn} / ${stats.workers}`, stats.workers ? `${stats.workers - Math.min(stats.workers, stats.checkedIn)} not checked in` : 'no workers assigned'],
    ['Overtime Today', formatMinutes(stats.overtime), 'beyond the normal day'],
  ];

  return <View className="flex-1 bg-brand-light"><TopNav title="Project Labour" actionLabel="Refresh" onActionPress={load} /><ScrollView className="flex-1 p-4 md:p-6" keyboardShouldPersistTaps="handled">
    <View className="flex-row flex-wrap gap-3 mb-5">{cards.map(([label, value, hint]) => <View key={label} className="bg-white rounded-xl p-4 flex-grow min-w-[150px] border border-gray-100">
      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500">{label}</Text>
      <AutoFitText value={String(value)} maxFontSize={24} minFontSize={16} className="font-bold" containerStyle={{ marginTop: 8 }} />
      <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-400 mt-1">{hint}</Text>
    </View>)}</View>
    <View style={{ flexDirection: isMobile ? 'column' : 'row', justifyContent: isMobile ? 'flex-start' : 'space-between', alignItems: isMobile ? 'flex-start' : 'center', marginBottom: 20, gap: 12, zIndex: 50, elevation: 50 }}>
      <View>
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-2xl font-bold text-brand-text">Today&apos;s Attendance</Text>
        <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-500 mt-0.5">{prettyToday}</Text>
      </View>
      <View style={{ flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'stretch' : 'center', gap: 12, width: isMobile ? '100%' : 'auto' }}>
        <SearchInput
          placeholder="Search worker or project..."
          value={search}
          onChangeText={setSearch}
          items={rows}
          entityLabel="labour"
          className={isMobile ? "w-full" : "w-80"}
          getLocalResults={(query) => rows.filter(r => `${r.workerName} ${r.projectName}`.toLowerCase().includes(query.toLowerCase())).map(r => ({ id: r.key, title: r.workerName, subtitle: r.projectName }))}
        />
        <Pressable style={{ minHeight: 44, minWidth: 44, justifyContent: 'center' }} onPress={() => router.push('/pm/payroll')} className="bg-brand-orange rounded-lg px-4 py-2">
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-bold text-center">View Payroll</Text>
        </Pressable>
      </View>
    </View>
    {!!error && <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-600 mb-4">{error}</Text>}
    {loading ? <ActivityIndicator color="#F97316" /> : visible.length === 0 ? (
      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500 p-4">
        {rows.length ? 'No worker or project matches your search.' : stats.sites ? 'No workers are assigned to your live projects yet.' : 'You have no live projects.'}
      </Text>
    ) : visible.map(r => {
      const a = r.record;
      const style = STATE_STYLE[r.state];
      return <View key={r.key} className="bg-white rounded-xl p-5 mb-3 border border-gray-100">
        <View className="flex-row items-start justify-between gap-3">
          <View className="flex-1 min-w-0">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="font-bold text-lg">{r.workerName}</Text>
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500 mt-1">{r.projectName}</Text>
          </View>
          <View className={`px-2.5 py-1 rounded-full border ${style.bg}`}>
            <Text maxFontSizeMultiplier={1.3} className={`text-xs font-bold ${style.text}`}>{r.state}</Text>
          </View>
        </View>
        {a?.check_in_time ? <View className="flex-row flex-wrap gap-4 mt-4">
          <Text maxFontSizeMultiplier={1.3}>Check-in: {time(a.check_in_time)}</Text>
          <Text maxFontSizeMultiplier={1.3}>Check-out: {a.check_out_time ? time(a.check_out_time) : 'Still on site'}</Text>
          <Text maxFontSizeMultiplier={1.3}>Hours: {a.check_out_time || a.hours_worked != null ? formatHoursMinutes(a.hours_worked, a.check_in_time, a.check_out_time) : 'In progress'}</Text>
        </View> : null}
      </View>;
    })}
  </ScrollView></View>;
}
