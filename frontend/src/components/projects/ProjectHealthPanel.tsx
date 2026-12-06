import React, { useEffect, useState } from 'react';
import { View, Text, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { supabase } from '@/lib/supabase';
import { plannedProgress, scheduleState, type ScheduleState } from '@/services/dashboardData';
import { todayKey } from '@/services/workerData';
import { formatMoney } from '@/utils/format';

type Project = { id: string; status?: string | null; total_budget?: number | null; spent_cost?: number | null; completion_percentage?: number | null; start_date?: string | null; end_date?: string | null };
type Stage = { id: string; title: string | null; status: string | null; due_date: string | null; completion_percentage: number | null; allocated_budget: number | null; project_id: string };

const STATE: Record<ScheduleState, { label: string; color: string; bg: string }> = {
  'On track': { label: 'On track', color: '#047857', bg: '#ECFDF5' },
  Behind: { label: 'Behind plan', color: '#B45309', bg: '#FFFBEB' },
  Delayed: { label: 'Delayed', color: '#B91C1C', bg: '#FEF2F2' },
  'Not started': { label: 'Not started', color: '#475569', bg: '#F1F5F9' },
  'No plan': { label: 'No schedule', color: '#475569', bg: '#F1F5F9' },
};
const day = (v?: string | null) => (v ? String(v).slice(0, 10) : null);
const pretty = (v: string) => new Date(`${v}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

function Bar({ value, color, marker }: { value: number; color: string; marker?: number | null }) {
  return <View className="mt-2">
    <View className="h-2 rounded-full bg-slate-100 overflow-hidden"><View style={{ width: `${Math.max(1.5, Math.min(100, value))}%`, backgroundColor: color }} className="h-full rounded-full" /></View>
    {/* Plan marker, hidden near 0% where it would look like a glitch */}
    {marker !== undefined && marker !== null && marker >= 3 && <View style={{ position: 'absolute', left: `${Math.min(99, marker)}%`, top: -4, width: 2, height: 16, backgroundColor: '#334155', borderRadius: 1 }} />}
  </View>;
}

/**
 * Project health, as on a construction site's status board: work done against the plan, budget used,
 * handover countdown and the stage (milestone) timeline.
 */
export function ProjectHealthPanel({ project }: { project: Project }) {
  const { width } = useWindowDimensions();
  const narrow = width < 768;
  const [stages, setStages] = useState<Stage[] | null>(null);
  useEffect(() => {
    let active = true;
    (supabase as any).from('milestones').select('id, project_id, title, status, due_date, completion_percentage, allocated_budget')
      .eq('project_id', project.id).order('due_date', { ascending: true })
      .then(({ data }: { data: Stage[] | null }) => { if (active) setStages(data || []); });
    return () => { active = false; };
  }, [project.id, project.completion_percentage]);

  const today = todayKey();
  const start = day(project.start_date), end = day(project.end_date);
  const progress = Math.max(0, Math.min(100, Number(project.completion_percentage) || 0));
  const planned = stages ? plannedProgress(stages, start, end, today) : null;
  const state = scheduleState(progress, planned, end, today, start);
  const budget = Number(project.total_budget) || 0, spent = Number(project.spent_cost) || 0;
  const used = budget > 0 ? spent / budget * 100 : null;
  const ahead = used !== null && used >= 10 && used > progress + 15;
  const left = end ? daysBetween(today, end) : null;
  const closed = ['completed', 'cancelled', 'archived'].includes(String(project.status || '').toLowerCase());
  const s = STATE[state];

  const tile = 'rounded-2xl border border-slate-100 bg-slate-50/60 p-4';
  return <View className="pt-6 border-t border-gray-100">
    <View style={{ flexDirection: narrow ? 'column' : 'row', gap: 12 }}>
      <View style={{ flex: 1.3, minWidth: 0 }} className={tile}>
        <View className="flex-row items-center justify-between">
          <Text className="text-[11px] uppercase font-bold tracking-wider text-slate-500">Work done</Text>
          <View style={{ backgroundColor: s.bg }} className="px-2 py-0.5 rounded-full"><Text style={{ color: s.color }} className="text-[11px] font-bold">{s.label}</Text></View>
        </View>
        <Text className="text-2xl font-extrabold text-slate-900 mt-1">{Math.round(progress)}%</Text>
        <Bar value={progress} color={state === 'Delayed' ? '#ef4444' : state === 'Behind' ? '#f59e0b' : '#f97316'} marker={planned} />
        <Text className="text-xs text-slate-500 mt-2">{planned === null ? 'Add milestone due dates to compare with the plan' : `Planned by today: ${Math.round(planned)}%${planned >= 3 ? ' (dark marker on the bar)' : ''}`}</Text>
      </View>
      <View style={{ flex: 1.3, minWidth: 0 }} className={tile}>
        <Text className="text-[11px] uppercase font-bold tracking-wider text-slate-500">Budget used</Text>
        <Text className={`text-2xl font-extrabold mt-1 ${ahead ? 'text-red-600' : 'text-slate-900'}`}>{used === null ? '—' : `${Math.round(used)}%`}</Text>
        <Bar value={used ?? 0} color={ahead || (used ?? 0) > 100 ? '#ef4444' : '#10b981'} />
        <Text className="text-xs text-slate-500 mt-2">{formatMoney(spent)} spent of {budget ? formatMoney(budget) : 'no budget'}{ahead ? ' · spending ahead of progress' : ''}</Text>
      </View>
      <View style={{ flex: 1, minWidth: 0 }} className={tile}>
        <Text className="text-[11px] uppercase font-bold tracking-wider text-slate-500">Handover</Text>
        <Text className="text-lg font-extrabold text-slate-900 mt-1">{end ? pretty(end) : 'Not set'}</Text>
        <Text className={`text-xs mt-2 ${left !== null && left < 0 && !closed ? 'text-red-600 font-semibold' : 'text-slate-500'}`}>
          {left === null || closed ? (start ? `Started ${pretty(start)}` : '') : left < 0 ? `${-left} days past planned finish` : `${left} days left`}
        </Text>
      </View>
    </View>

    {!!stages?.length && <View className="mt-6">
      <View className="flex-row items-center gap-2 mb-3">
        <Ionicons name="git-commit-outline" size={16} color="#c2410c" />
        <Text className="text-sm font-bold text-slate-800">Stage timeline</Text>
        <Text className="text-xs text-slate-500">({stages.filter(x => x.status === 'Completed').length} of {stages.length} complete)</Text>
      </View>
      <View style={{ flexDirection: narrow ? 'column' : 'row', gap: narrow ? 10 : 0 }}>
        {stages.map((st, i) => {
          const pct = Math.max(0, Math.min(100, Number(st.completion_percentage) || 0));
          const done = st.status === 'Completed' || pct >= 100;
          const due = day(st.due_date);
          const late = !done && due !== null && due < today;
          const color = done ? '#10b981' : late ? '#ef4444' : pct > 0 ? '#f97316' : '#cbd5e1';
          return <View key={st.id} style={{ flex: 1, minWidth: 0, flexDirection: narrow ? 'row' : 'column', alignItems: narrow ? 'center' : 'stretch', gap: narrow ? 10 : 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: done ? color : '#fff', borderWidth: 2, borderColor: color, alignItems: 'center', justifyContent: 'center' }}>
                {done ? <Ionicons name="checkmark" size={13} color="#fff" /> : <Text style={{ color, fontSize: 10, fontWeight: '800' }}>{i + 1}</Text>}
              </View>
              {!narrow && i < stages.length - 1 && <View style={{ flex: 1, height: 3, marginHorizontal: 4, borderRadius: 2, backgroundColor: done ? '#10b981' : '#e2e8f0' }} />}
            </View>
            <View style={{ paddingRight: 8, marginTop: narrow ? 0 : 8, flex: narrow ? 1 : undefined, minWidth: 0 }}>
              <Text numberOfLines={1} className="text-xs font-bold text-slate-800">{st.title || `Stage ${i + 1}`}</Text>
              <Text numberOfLines={1} style={{ color: late ? '#b91c1c' : '#64748b' }} className="text-[11px]">{done ? 'Completed' : `${pct}%`}{due ? ` · ${late ? 'was due' : 'due'} ${new Date(`${due}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}</Text>
            </View>
          </View>;
        })}
      </View>
    </View>}
  </View>;
}
