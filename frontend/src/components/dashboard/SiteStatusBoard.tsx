import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, Pressable, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useTheme } from '@/context/ThemeContext';
import { loadSiteStatus, type ProjectHealth, type ScheduleState, type SiteToday } from '@/services/dashboardData';
import { todayKey } from '@/services/workerData';

type IconName = keyof typeof Ionicons.glyphMap;

const STATE_STYLE: Record<ScheduleState, { bg: string; text: string; dot: string; label: string }> = {
  'On track': { bg: 'bg-emerald-50 dark:bg-emerald-950', text: 'text-emerald-700 dark:text-emerald-300', dot: '#10b981', label: 'On track' },
  Behind: { bg: 'bg-amber-50 dark:bg-amber-950', text: 'text-amber-700 dark:text-amber-300', dot: '#f59e0b', label: 'Behind plan' },
  Delayed: { bg: 'bg-red-50 dark:bg-red-950', text: 'text-red-700 dark:text-red-300', dot: '#ef4444', label: 'Delayed' },
  'Not started': { bg: 'bg-slate-100 dark:bg-slate-800', text: 'text-slate-600 dark:text-slate-300', dot: '#94a3b8', label: 'Not started' },
  'No plan': { bg: 'bg-slate-100 dark:bg-slate-800', text: 'text-slate-600 dark:text-slate-300', dot: '#94a3b8', label: 'No schedule' },
};

const money = (n: number) => n >= 1_000_000 ? `Rs. ${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `Rs. ${(n / 1000).toFixed(0)}K` : `Rs. ${Math.round(n)}`;
const shortDate = (ymd: string) => new Date(`${ymd}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const dueText = (days: number) => days < 0 ? `${-days} day${days === -1 ? '' : 's'} overdue` : days === 0 ? 'due today' : `in ${days} day${days === 1 ? '' : 's'}`;

function TodayTile({ icon, label, value, note, tone }: { icon: IconName; label: string; value: string; note: string; tone: string }) {
  return <View style={{ flexGrow: 1, flexBasis: 220, minWidth: 0 }} className="flex-row items-center gap-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4">
    <View style={{ backgroundColor: `${tone}1A` }} className="w-11 h-11 rounded-xl items-center justify-center"><Ionicons name={icon} size={20} color={tone} /></View>
    <View className="flex-1 min-w-0">
      <Text className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{label}</Text>
      <Text className="text-xl font-bold text-slate-900 dark:text-white">{value}</Text>
      <Text numberOfLines={1} className="text-xs text-slate-500 dark:text-slate-400">{note}</Text>
    </View>
  </View>;
}

/** Progress bar with a marker where the plan says the work should be today. */
function ProgressTrack({ progress, planned, state }: { progress: number; planned: number | null; state: ScheduleState }) {
  const color = STATE_STYLE[state].dot === '#94a3b8' ? '#f97316' : STATE_STYLE[state].dot;
  return <View className="mt-3">
    <View className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
      <View style={{ width: `${Math.max(progress, 1.5)}%`, backgroundColor: color }} className="h-full rounded-full" />
    </View>
    {/* Plan marker: where the work should be today. Hidden near 0%, where it would look like a glitch. */}
    {planned !== null && planned >= 3 && <View style={{ position: 'absolute', left: `${Math.min(99, planned)}%`, top: -4, alignItems: 'center' }} accessibilityLabel={`Planned ${Math.round(planned)} percent`}>
      <View style={{ width: 2, height: 18, backgroundColor: '#334155', borderRadius: 1 }} />
    </View>}
  </View>;
}

function ProjectSiteCard({ p, onOpen }: { p: ProjectHealth; onOpen: () => void }) {
  const { isDark } = useTheme();
  const s = STATE_STYLE[p.state];
  const overBudgetPace = p.budgetUsed !== null && p.budgetUsed >= 10 && p.budgetUsed > p.progress + 15;
  return <Pressable accessibilityRole="button" accessibilityLabel={`Open ${p.name}`} onPress={onOpen}
    style={{ flex: 1, minWidth: 0 }}
    className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 hover:border-orange-300 active:bg-orange-50">
    <View className="flex-row items-start justify-between gap-3">
      <View className="flex-1 min-w-0">
        <Text numberOfLines={1} className="text-base font-bold text-slate-900 dark:text-white">{p.name}</Text>
        <View className="flex-row items-center gap-1 mt-1">
          <Ionicons name="location-outline" size={13} color="#94a3b8" />
          <Text numberOfLines={1} className="text-xs text-slate-500 dark:text-slate-400">{p.location || 'Location not set'}</Text>
        </View>
      </View>
      <View className={`flex-row items-center gap-1.5 px-2.5 py-1 rounded-full ${s.bg}`}>
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: s.dot }} />
        <Text className={`text-xs font-bold ${s.text}`}>{s.label}</Text>
      </View>
    </View>

    <View className="flex-row items-end justify-between mt-4">
      <Text className="text-3xl font-extrabold text-slate-900 dark:text-white">{Math.round(p.progress)}%</Text>
      <Text className="text-xs text-slate-500 dark:text-slate-400 mb-1">{p.planned === null ? 'work done' : `work done · plan ${Math.round(p.planned)}%`}</Text>
    </View>
    <ProgressTrack progress={p.progress} planned={p.planned} state={p.state} />

    <View className="flex-row gap-3 mt-4">
      <View className="flex-1 min-w-0 rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
        <Text className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Budget used</Text>
        <Text className={`text-sm font-bold mt-1 ${overBudgetPace ? 'text-red-600' : 'text-slate-800 dark:text-slate-100'}`}>{p.budgetUsed === null ? 'No budget' : `${Math.round(p.budgetUsed)}%`}</Text>
        <Text numberOfLines={1} className="text-xs text-slate-500">{money(p.spent)} of {money(p.budget)}</Text>
      </View>
      <View className="flex-1 min-w-0 rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
        <Text className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Handover</Text>
        <Text className="text-sm font-bold mt-1 text-slate-800 dark:text-slate-100">{p.endDate ? shortDate(p.endDate) : 'Not set'}</Text>
        <Text numberOfLines={1} className={`text-xs ${p.daysToFinish !== null && p.daysToFinish < 0 ? 'text-red-600' : 'text-slate-500'}`}>{p.daysToFinish === null ? '—' : p.daysToFinish < 0 ? `${-p.daysToFinish} days late` : `${p.daysToFinish} days left`}</Text>
      </View>
    </View>

    <View className="mt-4 flex-row items-center gap-2">
      <Ionicons name="flag-outline" size={15} color={isDark ? '#fdba74' : '#c2410c'} />
      <Text numberOfLines={1} className="flex-1 text-xs text-slate-600 dark:text-slate-300">
        {p.nextMilestone ? <><Text className="font-semibold">{p.nextMilestone.title}</Text>{` · ${p.nextMilestone.progress}% · ${dueText(p.nextMilestone.daysLeft)}`}</> : 'No open milestones'}
      </Text>
      {p.overdueMilestones > 0 && <Text className="text-xs font-bold text-red-600">{p.overdueMilestones} overdue</Text>}
    </View>

    <View className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex-row items-center justify-between">
      <View className="flex-row items-center gap-1.5">
        <Ionicons name="people-outline" size={15} color="#64748b" />
        <Text className="text-xs text-slate-600 dark:text-slate-300">{p.workersToday} worker{p.workersToday === 1 ? '' : 's'} today</Text>
      </View>
      <View className="flex-row items-center gap-1.5">
        <Ionicons name={p.reportToday ? 'checkmark-circle' : 'time-outline'} size={15} color={p.reportToday ? '#10b981' : '#f59e0b'} />
        <Text className={`text-xs font-semibold ${p.reportToday ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>{p.reportToday ? 'Site report in' : 'Report pending'}</Text>
      </View>
    </View>
  </Pressable>;
}

export function SiteStatusView({ projects, summary, onOpenProject }: { projects: ProjectHealth[]; summary: SiteToday; onOpenProject: (id: string) => void }) {
  const behind = projects.filter(p => p.state === 'Behind' || p.state === 'Delayed').length;
  return <View className="mb-6">
    <View className="flex-row flex-wrap gap-3 mb-4">
      <TodayTile icon="people" label="On site now" value={String(summary.workersOnSite)} note="checked in, not yet out" tone="#10b981" />
      <TodayTile icon="document-text" label="Site reports today" value={`${summary.reportsToday} / ${summary.projects}`} note={summary.reportsToday >= summary.projects ? 'all sites reported' : 'sites still to report'} tone="#3b82f6" />
      <TodayTile icon="cube" label="Deliveries this week" value={String(summary.deliveriesThisWeek)} note="orders due in 7 days" tone="#f97316" />
      <TodayTile icon="flag" label="Milestones next 14 days" value={String(summary.milestonesNext14)} note={behind ? `${behind} project${behind === 1 ? '' : 's'} behind plan` : 'all projects on plan'} tone={behind ? '#ef4444' : '#8b5cf6'} />
    </View>
    {projects.length === 0
      ? <Text className="text-sm text-slate-500">No active projects.</Text>
      : <ProjectCards projects={projects} onOpenProject={onOpenProject} />}
  </View>;
}

// Projects needing attention come first; with many projects only the first few cards are shown.
const SEVERITY: Record<ScheduleState, number> = { Delayed: 0, Behind: 1, 'On track': 2, 'No plan': 3, 'Not started': 4 };
const FIRST_CARDS = 6;
function ProjectCards({ projects, onOpenProject }: { projects: ProjectHealth[]; onOpenProject: (id: string) => void }) {
  const [showAll, setShowAll] = useState(false);
  const { width } = useWindowDimensions();
  const columns = width < 768 ? 1 : width < 1280 ? 2 : 3;
  const ordered = useMemo(() => [...projects].sort((a, b) =>
    SEVERITY[a.state] - SEVERITY[b.state]
    || b.overdueMilestones - a.overdueMilestones
    || (a.nextMilestone?.daysLeft ?? 9999) - (b.nextMilestone?.daysLeft ?? 9999)), [projects]);
  const counts = (['Delayed', 'Behind', 'On track', 'Not started', 'No plan'] as ScheduleState[])
    .map(state => [state, projects.filter(p => p.state === state).length] as const).filter(([, n]) => n > 0);
  const visible = showAll ? ordered : ordered.slice(0, FIRST_CARDS);
  return <>
    {projects.length > 3 && <View className="flex-row flex-wrap items-center gap-2 mb-3">
      {counts.map(([state, n]) => <View key={state} className={`flex-row items-center gap-1.5 px-2.5 py-1 rounded-full ${STATE_STYLE[state].bg}`}>
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: STATE_STYLE[state].dot }} />
        <Text className={`text-xs font-bold ${STATE_STYLE[state].text}`}>{n} {STATE_STYLE[state].label.toLowerCase()}</Text>
      </View>)}
      <Text className="text-xs text-slate-500">· shown in order of attention needed</Text>
    </View>}
    {/* Even grid: cards in rows of equal columns, so a short last row does not stretch. */}
    <View style={{ gap: 16 }}>{Array.from({ length: Math.ceil(visible.length / columns) }, (_, r) => {
      const row = visible.slice(r * columns, r * columns + columns);
      return <View key={r} style={{ flexDirection: 'row', gap: 16 }}>
        {row.map(p => <ProjectSiteCard key={p.id} p={p} onOpen={() => onOpenProject(p.id)} />)}
        {Array.from({ length: columns - row.length }, (_, i) => <View key={`pad${i}`} style={{ flex: 1 }} />)}
      </View>;
    })}</View>
    {ordered.length > FIRST_CARDS && <Pressable accessibilityRole="button" onPress={() => setShowAll(v => !v)} style={{ minHeight: 44 }}
      className="mt-4 self-center flex-row items-center gap-1.5 px-4 py-2 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
      <Text className="text-sm font-semibold text-slate-700 dark:text-slate-200">{showAll ? 'Show fewer projects' : `Show all ${ordered.length} projects`}</Text>
      <Ionicons name={showAll ? 'chevron-up' : 'chevron-down'} size={16} color="#64748b" />
    </Pressable>}
  </>;
}

/** Daily site status for live projects: who is on site, which reports are in, and each project's schedule. */
export default function SiteStatusBoard({ pmId, projectRoute = '/admin/projects', refreshTrigger }: { pmId?: string; projectRoute?: string; refreshTrigger?: number }) {
  const router = useRouter();
  const [data, setData] = useState<{ projects: ProjectHealth[]; summary: SiteToday } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setError(''); setData(await loadSiteStatus(todayKey(), pmId)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load site status'); }
  }, [pmId]);
  useEffect(() => { void load(); }, [load, refreshTrigger]);
  if (error) return <Text className="text-sm text-red-600 mb-6">{error}</Text>;
  if (!data) return <View className="h-40 mb-6 rounded-2xl bg-slate-100 dark:bg-slate-900" />;
  return <SiteStatusView projects={data.projects} summary={data.summary} onOpenProject={id => router.push(`${projectRoute}/${id}` as any)} />;
}
