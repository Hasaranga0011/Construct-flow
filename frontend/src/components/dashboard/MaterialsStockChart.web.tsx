import React, { useEffect, useState } from 'react';
import { View, Text, ActivityIndicator } from 'react-native';
import { supabase } from '../../lib/supabase';
import { loadLiveProjects } from '@/services/dashboardData';
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';

export const MaterialsStockChart = () => {
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  const loadData = async () => {
    try {
      // Live projects only (not completed, cancelled, archived or test).
      const live = new Set((await loadLiveProjects()).map(p => p.id));
      const { data: matData, error } = await supabase
        .from('materials')
        .select('current_stock, minimum_threshold, project_id');

      if (error) throw error;

      let healthy = 0;
      let lowStock = 0;
      let outOfStock = 0;

      (matData || []).filter(row => row.project_id && live.has(row.project_id)).forEach(m => {
        const qty = m.current_stock || 0;
        const threshold = m.minimum_threshold || 1;
        if (qty === 0) {
          outOfStock++;
        } else if (qty < threshold) {
          lowStock++;
        } else {
          healthy++;
        }
      });

      setData([
        { name: 'Healthy', value: healthy, fill: '#10B981', status: 'healthy' }, // brand-success
        { name: 'Low Stock', value: lowStock, fill: '#F59E0B', status: 'low' }, // brand-warning
        { name: 'Out of Stock', value: outOfStock, fill: '#EF4444', status: 'out' } // brand-danger
      ].filter(d => d.value > 0)); // Don't show empty slices

    } catch (err) {
      console.warn('MaterialsStockChart failed', err);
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
    const channel = supabase.channel('msc-materials')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'materials' }, trigger)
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
        <Ionicons name="pie-chart-outline" size={48} color="#D1D5DB" />
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-400 mt-2">No material data available.</Text>
      </View>
    );
  }

  return (
    <View className="bg-white dark:bg-slate-900 rounded-2xl p-5 md:p-6 shadow-sm border border-slate-200 dark:border-slate-700 flex-1 min-h-[300px]">
      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-lg font-bold text-brand-text dark:text-slate-100 mb-1">Materials Stock Health</Text>
      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-slate-500 dark:text-slate-400 text-xs mb-2">Stock status of active projects</Text>

      <View className="flex-1 min-h-[200px]">
        {/* @ts-ignore */}
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={data}
              cx="50%"
              cy="50%"
              innerRadius={60}
              outerRadius={80}
              paddingAngle={5}
              dataKey="value"
              onClick={(d) => router.push(`/admin/materials?status=${d.payload.status}`)}
              style={{ cursor: 'pointer' }}
            >
              {data.map((entry, index) => (
                <Cell key={`cell-${index}`} fill={entry.fill} />
              ))}
            </Pie>
            <Tooltip
              formatter={(val) => [`${val} Items`, 'Count']}
              contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
            />
            <Legend verticalAlign="bottom" height={36} iconType="circle" wrapperStyle={{ fontSize: '12px' }} />
          </PieChart>
        </ResponsiveContainer>
      </View>
    </View>
  );
};
