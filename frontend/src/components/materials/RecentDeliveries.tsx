import React, { useEffect, useState } from 'react';
import { View, Text, ActivityIndicator } from 'react-native';
import { Icon } from '../ui/Icon';
import { supabase } from '../../lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { orderItemLabel } from '../../utils/procurement';
import { withMaterialNames } from '../../utils/materialNames';

const DeliveryRow = ({ title, project, time }: { title: string, project: string, time: string }) => {
  return (
    <View className="flex-row items-center py-3 border-b border-gray-50">
      {/* Icon */}
      <View className="w-11 h-11 rounded-full bg-orange-100 items-center justify-center mr-3">
        <Icon name="truck" size={16} color="#F97316" />
      </View>

      {/* Content */}
      <View className="flex-1">
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-brand-text font-bold text-sm mb-0.5">{title}</Text>
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500 text-xs">{project}</Text>
      </View>

      {/* Time */}
      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-400 text-xs">{time}</Text>
    </View>
  );
};

export const RecentDeliveries = ({ refreshTrigger = 0, projectId = '', allowedProjectIds }: { refreshTrigger?: number, projectId?: string, allowedProjectIds?: string[] }) => {
  const { user, role } = useAuth();
  const isPM = role === 'pm';
  const [deliveries, setDeliveries] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;

    const loadDeliveries = async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (!sessionData?.session) {
          if (isMounted) setLoading(false);
          return;
        }

        let pmProjectIds: string[] = [];
        if (isPM && user?.id) {
          if (allowedProjectIds) pmProjectIds = allowedProjectIds;
          else {
            const { data: projData, error: projectError } = await supabase.from('projects').select('id').eq('pm_id', user.id);
            if (projectError) throw projectError;
            pmProjectIds = (projData || []).map(p => p.id).filter((id): id is string => Boolean(id));
          }
          if (pmProjectIds.length === 0) {
            if (isMounted) {
              setDeliveries([]);
              setLoading(false);
            }
            return;
          }
        }

        let query = supabase
          .from('purchase_orders')
          .select(`
            id, items, status, material_id,
            actual_delivery, created_at, received_at, project_id,
            projects!inner(name)
          `)
          .eq('status', 'Received');

        if (projectId) {
          query = query.eq('project_id', projectId);
        } else if (isPM) {
          query = query.in('project_id', pmProjectIds);
        }

        const { data, error } = await query
          .order('received_at', { ascending: false, nullsFirst: false })
          .limit(5);

        if (error) throw error;

        const named = await withMaterialNames(data || []);
        if (isMounted) setDeliveries(named);
      } catch (error) {
        console.warn('Failed to load recent deliveries:', error);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadDeliveries();

    return () => { isMounted = false; };
  }, [refreshTrigger, projectId, isPM, user?.id, allowedProjectIds]);

  return (
    <View className="bg-white rounded-lg p-6 shadow-sm border border-gray-100">
      <View className="mb-4">
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-lg font-bold text-brand-text">Recent Deliveries</Text>
      </View>

      <View>
        {loading ? (
          <ActivityIndicator color="#F97316" />
        ) : deliveries.length === 0 ? (
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-400 text-sm">No recent deliveries.</Text>
        ) : (
          deliveries.map(d => {
            const projectName = d.projects?.name || 'Unknown';
            const itemsStr = d.items || d.material_name ? orderItemLabel(d, true) : 'Materials';

            return (
              <DeliveryRow
                key={d.id}
                title={`${itemsStr} received`}
                project={projectName}
                time={d.received_at ? new Date(d.received_at).toLocaleDateString() : (d.actual_delivery ? new Date(d.actual_delivery).toLocaleDateString() : new Date(d.created_at).toLocaleDateString())}
              />
            );
          })
        )}
      </View>
    </View>
  );
};
