import React from 'react';
import { View, Text } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

export type MilestoneProgressEntry = { milestone_id: string; title?: string | null; from?: number | null; to?: number | null; completed?: boolean | null };

/** Milestone progress recorded by a daily site report ("Substructure 40% → 65%"). */
export function ReportMilestoneProgress({ entries }: { entries?: MilestoneProgressEntry[] | null }) {
  const rows = Array.isArray(entries) ? entries.filter(e => e && e.milestone_id) : [];
  if (!rows.length) return null;
  return (
    <View className="mb-4">
      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-400 text-xs font-bold uppercase mb-2 tracking-wider">Milestone Progress</Text>
      <View className="gap-2">
        {rows.map(e => (
          <View key={e.milestone_id} className={`flex-row items-center gap-2 px-3 py-2 rounded-lg border ${e.completed ? 'bg-green-50 border-green-100' : 'bg-blue-50 border-blue-100'}`}>
            <Ionicons name={e.completed ? 'checkmark-circle' : 'trending-up'} size={16} color={e.completed ? '#16A34A' : '#2563EB'} />
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`text-xs font-semibold flex-1 ${e.completed ? 'text-green-800' : 'text-blue-800'}`}>
              {e.title || 'Milestone'}: {Number(e.from ?? 0)}% → {Number(e.to ?? 0)}%{e.completed ? ' (completed)' : ''}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}
