import React, { useEffect, useState } from 'react';
import { View, Text, ActivityIndicator } from 'react-native';
import { supabase } from '../../lib/supabase';
import { loadLiveProjects } from '@/services/dashboardData';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import Ionicons from '@expo/vector-icons/Ionicons';

const STATUS_COLORS: Record<string, string> = {
  'Suggested': '#8B5CF6', // purple
  'Pending Delivery': '#F59E0B', // orange
  'Pending': '#F59E0B',
  'Confirmed': '#3B82F6', // blue
  'Delivered': '#6366F1', // indigo
  'Received': '#10B981', // green
  'Rejected': '#EF4444', // red
  'Cancelled': '#9CA3AF' // gray
};

const STATUS_ORDER = ['Suggested', 'Pending', 'Pending Delivery', 'Confirmed', 'Delivered', 'Received', 'Rejected', 'Cancelled'];

export const PurchaseOrderPipelineChart = () => {
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const loadData = async () => {
    try {
      // Live projects only (not completed, cancelled, archived or test).
      const live = new Set((await loadLiveProjects()).map(p => p.id));
      const { data: poData, error } = await supabase
        .from('purchase_orders')
        .select('status, project_id');

      if (error) throw error;

      const counts: Record<string, number> = {};
      (poData || []).filter(row => row.project_id && live.has(row.project_id)).forEach(po => {
        const s = po.status || 'Unknown';
        counts[s] = (counts[s] || 0) + 1;
      });

      const formatted = Object.keys(counts).map(status => ({
        status,
        count: counts[status],
        fill: STATUS_COLORS[status] || '#CBD5E1'
      })).sort((a, b) => {
        const idxA = STATUS_ORDER.indexOf(a.status);
        const idxB = STATUS_ORDER.indexOf(b.status);
        return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
      });

      setData(formatted);
    } catch (err) {
      console.warn('PurchaseOrderPipelineChart failed', err);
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
    const channel = supabase.channel('popc-pos')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'purchase_orders' }, trigger)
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

  if (data.length === 0) {
    return (
      <View className="bg-white dark:bg-slate-900 rounded-2xl p-5 md:p-6 shadow-sm border border-slate-200 dark:border-slate-700 flex-1 min-h-[300px] items-center justify-center">
        <Ionicons name="bar-chart-outline" size={48} color="#D1D5DB" />
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-400 mt-2">No purchase orders found.</Text>
      </View>
    );
  }

  return (
    <View className="bg-white dark:bg-slate-900 rounded-2xl p-5 md:p-6 shadow-sm border border-slate-200 dark:border-slate-700 flex-1 min-h-[300px]">
      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-lg font-bold text-brand-text dark:text-slate-100 mb-1">Purchase Order Pipeline</Text>
      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-slate-500 dark:text-slate-400 text-xs mb-6">Purchase orders of active projects by status</Text>

      <View className="flex-1 min-h-[200px]">
        {/* @ts-ignore */}
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 0, right: 0, left: -20, bottom: 20 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f3f4f6" />
            <XAxis dataKey="status" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: '#6B7280' }} angle={-45} textAnchor="end" dy={10} />
            <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: '#9ca3af' }} />
            <Tooltip
              cursor={{ fill: '#f9fafb' }}
              contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
              formatter={(val) => [`${val} Orders`, 'Count']}
            />
            <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={50}>
              {data.map((entry, index) => (
                <Cell key={`cell-${index}`} fill={entry.fill} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </View>
    </View>
  );
};
