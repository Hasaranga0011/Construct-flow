import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { amenderName, amendmentChanges, type Amendment } from '@/utils/reportAmend';

const when = (value: string) => new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** "Corrected" badge with the full correction history: who, when, why, and old → new values. */
export function ReportAmendmentHistory({ amendments }: { amendments?: Amendment[] | null }) {
  const [open, setOpen] = useState(false);
  const rows = [...(amendments || [])].sort((a, b) => String(b.amended_at).localeCompare(String(a.amended_at)));
  if (!rows.length) return null;
  return (
    <View className="mt-3 border-t border-gray-100 pt-3">
      <Pressable accessibilityRole="button" accessibilityLabel="Show correction history" onPress={() => setOpen(v => !v)} style={{ minHeight: 36 }} className="flex-row items-center">
        <Ionicons name="create-outline" size={14} color="#B45309" />
        <Text className="text-xs font-semibold text-amber-700 ml-1.5">
          Corrected {rows.length === 1 ? 'once' : `${rows.length} times`} · last {when(rows[0].amended_at)} by {amenderName(rows[0])}
        </Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={14} color="#B45309" style={{ marginLeft: 4 }} />
      </Pressable>
      {open && rows.map(a => (
        <View key={a.id} className="bg-amber-50 border border-amber-100 rounded-lg p-3 mt-2">
          <Text className="text-xs font-semibold text-gray-800">{when(a.amended_at)} · {amenderName(a)}</Text>
          <Text className="text-xs text-gray-700 mt-1">Reason: {a.reason}</Text>
          {amendmentChanges(a).map(c => (
            <Text key={c.label} className="text-xs text-gray-600 mt-1">{c.label}: {c.from} → {c.to}</Text>
          ))}
        </View>
      ))}
    </View>
  );
}
