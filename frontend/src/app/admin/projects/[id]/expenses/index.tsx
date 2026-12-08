import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getApiUrl } from '../../../../../lib/apiUrl';
import { View, Text, ActivityIndicator, Pressable, Alert } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { useLocalSearchParams, useRouter, usePathname } from 'expo-router';
import { supabase } from '../../../../../lib/supabase';
import { TopNav } from '@/components/common/TopNav';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useResponsive } from '@/hooks/useResponsive';
import { AutoFitText } from '@/components/common/AutoFitText';
import { api } from '@/services/api';
import { isMaterialUsageOnly, projectSpendBreakdown } from '@/utils/projectSpend';

const money = (value: number) => `Rs. ${Math.round(value).toLocaleString('en-LK')}`;

/**
 * Project expenses: where the recorded spend comes from (materials received, paid wages, other
 * expenses), then the log of other expenses with their category and BOQ reference.
 */
export default function AdminExpensesIndexPage() {
  const { isMobile } = useResponsive();
  const { id } = useLocalSearchParams<{ id: string }>();
  const projectId = Array.isArray(id) ? id[0] : id;
  const router = useRouter();
  const portal = usePathname().split('/')[1];
  const showFinance = portal !== 'site-manager';
  const [loading, setLoading] = useState(true);
  const [expenses, setExpenses] = useState<any[]>([]);
  const [project, setProject] = useState<any>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const [slips, setSlips] = useState<any[]>([]);
  const [boqNames, setBoqNames] = useState<Record<string, string>>({});

  const fetchExpenses = useCallback(async () => {
    if (!projectId) return;
    try {
      setLoading(true);
      const { data: pData } = await supabase.from('projects').select(showFinance ? 'name, total_budget, spent_cost' : 'name').eq('id', projectId).single();
      if (pData) setProject(pData);

      const { data: sessionData } = await supabase.auth.getSession();
      const response = await fetch(`${getApiUrl()}/projects/${projectId}/expenses`, {
        headers: { Authorization: `Bearer ${sessionData.session?.access_token}` },
      });
      if (!response.ok) throw new Error('Failed to fetch expenses');
      setExpenses((await response.json()) || []);

      // BOQ names for each expense line; a missing list only hides the names.
      api.getFresh(`/projects/${projectId}/expense-references`)
        .then((rows: any) => setBoqNames(Object.fromEntries((Array.isArray(rows) ? rows : []).map((r: any) => [String(r.id), String(r.description || '')]))))
        .catch(() => setBoqNames({}));

      if (showFinance) {
        const [po, pay] = await Promise.all([
          supabase.from('purchase_orders').select('status, total_price, quantity_ordered, quantity_received').eq('project_id', projectId),
          supabase.from('salary_slips').select('status, total_amount, total_pay, counts_in_project_cost').eq('project_id', projectId).eq('status', 'Paid'),
        ]);
        setOrders(po.error ? [] : po.data || []);
        setSlips(pay.error ? [] : pay.data || []);
      }
    } catch (err: any) {
      Alert.alert('Error fetching expenses', err.message);
    } finally {
      setLoading(false);
    }
  }, [projectId, showFinance]);

  useEffect(() => {
    if (projectId) fetchExpenses();
  }, [projectId, fetchExpenses]);

  // Stock usage from site reports has no money value; it is shown in site reports, not here.
  const moneyExpenses = useMemo(() => expenses.filter(e => !isMaterialUsageOnly(e)), [expenses]);
  const usageLines = expenses.length - moneyExpenses.length;
  const totalSpent = moneyExpenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
  const spend = useMemo(() => projectSpendBreakdown(orders, slips, expenses), [orders, slips, expenses]);
  const recorded = project?.spent_cost == null ? null : Number(project.spent_cost);
  const budget = project?.total_budget == null ? null : Number(project.total_budget);

  return (
    <View className="flex-1 bg-brand-light dark:bg-[#0F172A]">
      <TopNav title={project ? `${project.name} Expenses` : 'Project Expenses'} showBackButton />

      <ScrollView keyboardShouldPersistTaps="handled" className={`flex-1 ${isMobile ? 'p-4' : 'p-6'}`}>
        {showFinance && project && <View className="bg-white dark:bg-[#1E293B] rounded-xl border border-gray-100 dark:border-gray-800 p-4 mb-5">
          <View className="flex-row flex-wrap justify-between gap-2 mb-3">
            <Text maxFontSizeMultiplier={1.3} className="font-bold text-lg text-brand-text dark:text-white">Where the project money went</Text>
            <Text maxFontSizeMultiplier={1.3} className="text-sm text-gray-500">Budget: {budget == null ? 'Not recorded' : money(budget)}</Text>
          </View>
          {([
            ['cube-outline', 'Materials received', 'Purchase orders, value of goods received on site', spend.materials],
            ['people-outline', 'Wages paid', 'Payroll: paid salary slips of site staff and workers', spend.wages],
            ['receipt-outline', 'Other expenses', 'Equipment hire, transport and other costs logged below', spend.other],
          ] as const).map(([icon, label, note, value]) => (
            <View key={label} className="flex-row items-center py-2 border-b border-gray-100 dark:border-gray-800">
              <Ionicons name={icon} size={18} color="#64748B" />
              <View className="flex-1 min-w-0 ml-3">
                <Text maxFontSizeMultiplier={1.3} className="font-semibold text-gray-900 dark:text-white">{label}</Text>
                <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-500">{note}</Text>
              </View>
              <Text maxFontSizeMultiplier={1.3} className="font-semibold text-gray-900 dark:text-white ml-2">{money(value)}</Text>
            </View>
          ))}
          <View className="flex-row items-center justify-between pt-3">
            <Text maxFontSizeMultiplier={1.3} className="font-bold text-gray-900 dark:text-white">Recorded spend</Text>
            <Text maxFontSizeMultiplier={1.3} className="font-bold text-lg text-gray-900 dark:text-white">{money(recorded ?? spend.total)}</Text>
          </View>
          {budget ? <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-500 mt-1">{Math.round(((recorded ?? spend.total) / budget) * 1000) / 10}% of the budget used</Text> : null}
          {recorded != null && Math.abs(recorded - spend.total) > 1 ? (
            <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-500 mt-1">The recorded total updates automatically when orders, payroll or expenses change.</Text>
          ) : null}
          <Pressable accessibilityRole="link" onPress={() => router.push(`/${portal}/materials/orders?project_id=${projectId}` as any)} style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text className="font-semibold text-orange-700">View project purchase orders</Text>
          </Pressable>
        </View>}

        <View className="flex-row flex-wrap gap-3 justify-between items-center mb-6">
          <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 160 }}>
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-2xl font-bold text-brand-text dark:text-white mb-1">Other expenses log</Text>
            <AutoFitText value={`Total: ${money(totalSpent)} · ${moneyExpenses.length} ${moneyExpenses.length === 1 ? 'expense' : 'expenses'}`} maxFontSize={14} minFontSize={11} className="text-gray-500 dark:text-gray-400" />
            <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-400 mt-1">Materials come from purchase orders and wages from payroll, so they are not logged here.</Text>
          </View>
          <Pressable style={{ minHeight: 44, minWidth: 44 }}
            accessibilityRole="button"
            accessibilityLabel="Add Expense"
            onPress={() => router.push(`/${portal}/projects/${projectId}/expenses/create` as any)}
            className="bg-brand-orange px-4 py-2.5 rounded-xl flex-row items-center"
          >
            <Ionicons name="add" size={20} color="white" className="mr-2" />
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-bold">Add Expense</Text>
          </Pressable>
        </View>

        {loading ? (
          <ActivityIndicator size="large" color="#F97316" className="mt-10" />
        ) : moneyExpenses.length === 0 ? (
          <View className="bg-white dark:bg-[#1E293B] rounded-2xl p-10 items-center justify-center mt-4 border border-gray-100 dark:border-gray-800 shadow-sm">
            <Ionicons name="receipt-outline" size={48} color="#9CA3AF" className="mb-4" />
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-brand-text dark:text-white font-bold text-lg mb-2">No other expenses logged yet</Text>
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500 dark:text-gray-400 text-center">Log equipment hire, transport and other site costs here.</Text>
          </View>
        ) : (
          <View className="flex-col gap-3 md:gap-4 pb-4">
            {moneyExpenses.map((expense) => {
              const boq = expense.boq_item_id ? boqNames[String(expense.boq_item_id)] : '';
              const category = expense.category || 'Other';
              return (
                <View key={expense.id} className="bg-white dark:bg-[#1E293B] rounded-xl p-4 shadow-sm border border-gray-100 dark:border-gray-800">
                  <View className="flex-row justify-between items-start gap-3">
                    <View className="flex-1 min-w-0">
                      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="font-bold text-lg text-gray-900 dark:text-white">{expense.title}</Text>
                      <View className="flex-row flex-wrap items-center gap-2 mt-1.5">
                        <View className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-full">
                          <Text maxFontSizeMultiplier={1.3} className="text-xs font-semibold text-slate-700 dark:text-slate-200">{category}</Text>
                        </View>
                        <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-500">
                          {expense.expense_date ? new Date(`${String(expense.expense_date).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'No date'}
                        </Text>
                      </View>
                    </View>
                    <Text maxFontSizeMultiplier={1.3} className="font-bold text-lg text-gray-900 dark:text-white shrink-0">{money(Number(expense.amount || 0))}</Text>
                  </View>
                  <Text maxFontSizeMultiplier={1.3} className="text-sm text-gray-600 dark:text-gray-300 mt-2">
                    BOQ item: {boq || (expense.boq_item_id ? 'Linked BOQ item' : 'Not linked')}
                  </Text>
                  {expense.description ? (
                    <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-600 dark:text-gray-400 text-sm mt-1">{expense.description}</Text>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
        {!loading && usageLines > 0 ? (
          <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-500 pb-12">
            {usageLines} material usage {usageLines === 1 ? 'entry is' : 'entries are'} recorded in the daily site reports (stock used, no money spent).
          </Text>
        ) : <View className="pb-12" />}
      </ScrollView>
    </View>
  );
}
