import React, { useEffect, useState } from 'react';
import { View, ActivityIndicator } from 'react-native';
import { supabase } from '../../lib/supabase';
import { loadLiveProjects } from '@/services/dashboardData';
import { HorizontalBarChart, HorizontalBarChartData } from '../common/HorizontalBarChart';
import { useRouter } from 'expo-router';
import { api } from '../../services/api';

export const BudgetUtilizationChart = () => {
  const [data, setData] = useState<HorizontalBarChartData[]>([]);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  const loadData = async () => {
    try {
      // Live projects only (not completed, cancelled, archived or test).
      const activeProjects = (await loadLiveProjects()).filter(p => p.id && p.name);

      // Count occurrences of each name to handle duplicates
      const nameCounts = activeProjects.reduce((acc, p) => {
        acc[p.name] = (acc[p.name] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

      const financialsList = await Promise.all(
        activeProjects.map(async p => {
          let spent = p.spent_cost !== null && p.spent_cost !== undefined ? Number(p.spent_cost) : null;
          if (spent === null || isNaN(spent)) {
            const fin = await api.projects.financials(p.id).catch(() => null);
            spent = fin ? (fin.actual_spend || 0) : 0;
          }
          return { ...p, budget: Number(p.total_budget) || 0, spent };
        })
      );

      const formatted = financialsList.map(p => {
        const spent = p.spent || 0;

        // Division by zero guard
        const isBudgetZero = p.budget <= 0;
        const percent = isBudgetZero ? 0 : Math.round((spent / p.budget) * 100);

        let fill = '#10B981'; // brand-success
        if (percent >= 100) fill = '#EF4444'; // brand-danger
        else if (percent >= 70) fill = '#F59E0B'; // brand-warning

        // Format names to avoid duplicates
        let label = p.name;
        if (nameCounts[p.name] > 1 && p.location) {
          const shortLoc = p.location.split(',')[0];
          label = `${p.name} - ${shortLoc}`;
        }

        const formatCurrency = (val: number) => `Rs. ${(val/1_000_000).toFixed(1)}M`;
        const spentText = formatCurrency(spent);
        const budgetText = isBudgetZero ? 'No budget set' : formatCurrency(p.budget);

        return {
          id: p.id,
          label,
          value: percent,
          color: fill,
          tooltipTitle: label,
          // Budget used next to work done: spending far ahead of progress is an early overrun warning.
          tooltipSubtitle: `Spent ${spentText} of ${budgetText} · work done ${Math.round(Number(p.completion_percentage) || 0)}%`,
        };
      }).sort((a, b) => b.value - a.value);

      setData(formatted);
    } catch (err) {
      console.warn('BudgetUtilizationChart failed', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadData(); }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const trigger = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { loadData(); }, 600);
    };
    const channel = supabase.channel('buc-projects')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'projects' }, trigger)
      .subscribe();
    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, []);

  if (loading) {
    return (
      <View className="bg-white dark:bg-slate-900 rounded-2xl p-5 md:p-6 shadow-sm border border-slate-200 dark:border-slate-700 flex-1 min-h-[300px] items-center justify-center">
        <ActivityIndicator color="#F97316" size="large" />
      </View>
    );
  }

  // Check if ALL projects have 0% utilization
  const allZero = data.length > 0 && data.every(d => d.value === 0);
  const emptyMessage = allZero
    ? "No spending recorded yet. Utilization will appear here once expenses, received orders or payroll are logged."
    : "No active projects found.";

  return (
    <HorizontalBarChart
      title="Budget Utilization"
      subtitle="Spent cost % by active project"
      data={allZero ? [] : data}
      emptyMessage={emptyMessage}
      onRowPress={(row) => router.push(`/admin/projects/${row.id}` as any)}
      showReferenceLine={true}
    />
  );
};
