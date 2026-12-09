import { cleanMoneyInput, groupMoneyInput } from '@/lib/amount';
import { DateField } from '@/components/common/DateField';
import { getApiUrl } from '../../../../../lib/apiUrl';
import { BoqItemSelect } from '@/components/projects/BoqItemSelect';
import React, { useState } from 'react';
import { View, Text, TextInput, Pressable, ActivityIndicator } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { supabase } from '../../../../../lib/supabase';
import { TopNav } from '@/components/common/TopNav';
import Ionicons from '@expo/vector-icons/Ionicons';
import { toast } from '../../../../../lib/toast';
import { useResponsive } from '@/hooks/useResponsive';
import { colomboToday } from '@/utils/procurement';
import { apiErrorMessage } from '../../../../../services/api';

// Materials (purchase orders) and wages (payroll) reach project cost automatically,
// so expenses cover only other spending. "Other" needs a reason.
const EXPENSE_CATEGORIES = ['Equipment', 'Other'] as const;

export default function AdminCreateExpensePage() {
  const { isMobile } = useResponsive();
  const { id: projectId } = useLocalSearchParams();
  const router = useRouter();

  const [category, setCategory] = useState<string>('Equipment');
  const [form, setForm] = useState({
    title: '',
    description: '',
    amount: '',
    expense_date: colomboToday()
  });
  const [loading, setLoading] = useState(false);
  const [boqItemId, setBoqItemId] = useState('');
  const [boqChoices, setBoqChoices] = useState(0);

  const handleSubmit = async () => {
    if (!form.title.trim() || !form.amount) {
      toast.error('Title and Amount are required');
      return;
    }
    if (boqChoices > 0 && !boqItemId) {
      toast.error('Choose a BOQ reference. This project has a BOQ, so every expense must link to one of its items.');
      return;
    }
    if (!(Number(form.amount) > 0)) {
      toast.error('Amount must be greater than zero.');
      return;
    }
    if (category === 'Other' && form.description.trim().length < 3) {
      toast.error('Enter the reason for this "Other" expense.');
      return;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.expense_date || '')) {
      toast.error('Choose a valid expense date.');
      return;
    }
    if (form.expense_date > colomboToday()) {
      toast.error('Expense date cannot be in the future.');
      return;
    }


    try {
      setLoading(true);
      const { data: sessionData } = await supabase.auth.getSession();

      const payload: any = {
        boq_item_id: boqItemId || undefined,
        project_id: Array.isArray(projectId) ? projectId[0] : projectId,
        title: form.title,
        description: form.description || null,
        amount: parseFloat(form.amount),
        expense_date: form.expense_date,
        category,
      };

      const response = await fetch(`${getApiUrl()}/projects/${payload.project_id}/expenses`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${sessionData.session?.access_token}`
        },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(apiErrorMessage(err) || "Failed to create expense");
      }

      toast.success('Expense added successfully');
      router.back();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <View className="flex-1 bg-brand-light dark:bg-[#0F172A]">
      <TopNav title="Add Expense" showBackButton />

      <ScrollView keyboardShouldPersistTaps="handled" className={`flex-1 ${isMobile ? 'p-4' : 'p-6'}`}>
        <View className="bg-white dark:bg-[#1E293B] rounded-3xl p-6 shadow-sm mb-10 border border-gray-100 dark:border-gray-800 max-w-2xl w-full mx-auto">

          <BoqItemSelect expenseContext projectId={String(projectId || '')} value={boqItemId} onChange={id => setBoqItemId(id)} onChoicesLoaded={setBoqChoices} />
          {/* Expense Category Selector */}
          <View className="mb-5">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-700 dark:text-gray-300 font-bold mb-2">
              Expense Category
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {EXPENSE_CATEGORIES.map((cat) => (
                <Pressable
                  key={cat}
                  onPress={() => setCategory(cat)}
                  className={`px-4 py-2 rounded-xl border ${
                    category === cat
                      ? 'bg-brand-orange border-brand-orange'
                      : 'bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700'
                  }`}
                >
                  <Text className={`text-xs font-bold ${category === cat ? 'text-white' : 'text-gray-700 dark:text-gray-300'}`}>
                    {cat}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View className="mt-3 p-3 rounded-xl bg-blue-50 dark:bg-gray-800 border border-blue-200 dark:border-gray-700">
              <Text className="text-xs text-blue-900 dark:text-blue-200 leading-5">
                Materials bought through Purchase Orders and wages paid through Payroll are added to the project cost automatically. Record only other spending here (equipment hire, transport, small cash purchases, casual labour).
              </Text>
            </View>
          </View>

          <View className="mb-4">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-700 dark:text-gray-300 font-bold mb-2">Expense Title *</Text>
            <View className="flex-row items-center bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl px-4 py-3">
              <Ionicons name="pricetag-outline" size={20} color="#9CA3AF" className="mr-3" />
              <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
                className="flex-1 text-gray-800 dark:text-white font-medium"
                placeholder="e.g., Concrete mixer hire, Transport"
                placeholderTextColor="#9CA3AF"
                value={form.title}
                onChangeText={(t) => setForm({...form, title: t})}
              />
            </View>
          </View>

          <View className="mb-4">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-700 dark:text-gray-300 font-bold mb-2">Amount (Rs.) *</Text>
            <View className="flex-row items-center bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl px-4 py-3">
              <Ionicons name="cash-outline" size={20} color="#EF4444" className="mr-3" />
              <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
                className="flex-1 text-gray-800 dark:text-white font-medium"
                placeholder="0.00"
                placeholderTextColor="#9CA3AF"
                keyboardType="numeric"
                value={groupMoneyInput(form.amount)}
                editable
                onChangeText={(t) => setForm({...form, amount: cleanMoneyInput(t)})}
              />
            </View>
          </View>

          <View className="mb-4">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-700 dark:text-gray-300 font-bold mb-2">Expense Date *</Text>
            <View className="w-full">
              <DateField label="Expense Date" value={form.expense_date} onChange={(t) => setForm({...form, expense_date: t})} />
            </View>
          </View>

          <View className="mb-6">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-700 dark:text-gray-300 font-bold mb-2">{category === 'Other' ? 'Reason *' : 'Description (Optional)'}</Text>
            <View className="bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl px-4 py-3 min-h-[100px]">
              <TextInput maxFontSizeMultiplier={1.3}
                className="flex-1 text-gray-800 dark:text-white font-medium text-left align-top"
                placeholder="Add any extra details about this expense..."
                placeholderTextColor="#9CA3AF"
                multiline
                numberOfLines={4}
                value={form.description}
                onChangeText={(t) => setForm({...form, description: t})}
              />
            </View>
          </View>

          <Pressable style={{ minHeight: 48 }}
            onPress={handleSubmit}
            disabled={loading}
            className={`py-4 rounded-xl items-center justify-center flex-row ${loading ? 'bg-orange-400' : 'bg-brand-orange'}`}
          >
            {loading ? (
              <ActivityIndicator color="white" />
            ) : (
              <>
                <Ionicons name="add-circle-outline" size={20} color="white" className="mr-2" />
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-bold text-lg">
                  Save Expense
                </Text>
              </>
            )}
          </Pressable>

        </View>
      </ScrollView>
    </View>
  );
}
