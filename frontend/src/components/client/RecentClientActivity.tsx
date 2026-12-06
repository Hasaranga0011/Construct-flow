import React, { useEffect, useState } from 'react';
import { View, Text, ActivityIndicator } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Icon } from '../ui/Icon';
import { supabase } from '../../lib/supabase';
import { formatCurrencyExact } from '../../utils/format';

const ActivityRow = ({ 
  action, 
  project, 
  time, 
  iconFamily: IconFamily, 
  iconName, 
  iconColor 
}: { 
  action: string, 
  project: string, 
  time: string, 
  iconFamily: any, 
  iconName: string, 
  iconColor: string 
}) => {
  return (
    <View className="flex-row items-start mb-5">
      <View className="w-8 h-8 rounded-full items-center justify-center mr-3 bg-gray-50 border border-gray-100">
        <IconFamily name={iconName} size={14} color={iconColor} />
      </View>
      <View className="flex-1">
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-brand-text font-bold text-sm mb-0.5">{action}</Text>
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500 text-xs">{project} · {time}</Text>
      </View>
    </View>
  );
};

type Activity = { id: string; kind: 'invite' | 'payment' | 'variation'; action: string; at: string; project_id?: string | null };

export const RecentClientActivity = ({ refreshTrigger = 0 }: { refreshTrigger?: number }) => {
  const [activities, setActivities] = useState<(Activity & { projectName: string })[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;
    
    const loadActivities = async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (!sessionData?.session) {
          if (isMounted) setLoading(false);
          return;
        }

        // A client account's history, newest first: invitations, payments received and variation decisions.
        const db: any = supabase;
        const [invites, payments, variations, projects] = await Promise.all([
          db.from('client_activity').select('id, action, created_at, project_id').order('created_at', { ascending: false }).limit(10),
          db.from('client_payment_schedule').select('id, description, amount, paid_at, updated_at, project_id').eq('status', 'Paid').order('updated_at', { ascending: false }).limit(10),
          db.from('variation_orders').select('id, title, amount, status, updated_at, project_id').in('status', ['Approved', 'Rejected', 'Implemented']).order('updated_at', { ascending: false }).limit(10),
          db.from('projects').select('id, name, is_test'),
        ]);
        if (invites.error && payments.error && variations.error) throw invites.error;
        const project = new Map<string, { name: string; is_test?: boolean }>((projects.data || []).map((p: any) => [p.id, p]));
        const rows: Activity[] = [
          ...(invites.error ? [] : invites.data || []).map((a: any) => ({ id: `i-${a.id}`, kind: 'invite' as const, action: a.action || 'Client invited', at: a.created_at, project_id: a.project_id })),
          ...(payments.error ? [] : payments.data || []).map((a: any) => ({ id: `p-${a.id}`, kind: 'payment' as const, action: `Payment received: ${formatCurrencyExact(Number(a.amount) || 0)}${a.description ? ` (${a.description})` : ''}`, at: a.paid_at || a.updated_at, project_id: a.project_id })),
          ...(variations.error ? [] : variations.data || []).map((a: any) => ({ id: `v-${a.id}`, kind: 'variation' as const, action: `Variation ${String(a.status).toLowerCase()}: ${a.title}`, at: a.updated_at, project_id: a.project_id })),
        ];
        const visible = rows
          .filter(r => r.at && !project.get(r.project_id || '')?.is_test)
          .map(r => ({ ...r, projectName: r.project_id ? project.get(r.project_id)?.name || 'Project removed' : 'No project yet' }))
          .sort((a, b) => String(b.at).localeCompare(String(a.at)))
          .slice(0, 6);
        if (isMounted) setActivities(visible);
      } catch (error) {
        console.warn('Failed to load client activity:', error);
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    
    loadActivities();
    return () => { isMounted = false; };
  }, [refreshTrigger]);

  const getIconProps = (kind: Activity['kind']) => {
    if (kind === 'payment') return { iconFamily: Ionicons, iconName: 'cash-outline', iconColor: '#10B981' };
    if (kind === 'variation') return { iconFamily: Ionicons, iconName: 'document-text-outline', iconColor: '#F59E0B' };
    return { iconFamily: Ionicons, iconName: 'person-add-outline', iconColor: '#8B5CF6' };
  };

  const getTimeAgo = (dateString: string) => {
    const date = new Date(dateString);
    const now = new Date();
    const diffInMinutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60000));
    if (diffInMinutes < 1) return 'just now';
    if (diffInMinutes < 60) return `${diffInMinutes} min ago`;
    const diffInHours = Math.floor(diffInMinutes / 60);
    if (diffInHours < 24) return `${diffInHours} h ago`;
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };

  return (
    <View className="bg-white rounded-lg p-6 shadow-sm border border-gray-100 mb-6 min-h-[250px]">
      <View className="flex-row items-center mb-6">
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-lg font-bold text-brand-text mr-2">Recent Client Activity</Text>
        <Icon name="chart-line" size={14} color="#9CA3AF" />
      </View>

      <View>
        {loading ? (
          <View className="py-4 items-center justify-center">
             <ActivityIndicator color="#F97316" />
          </View>
        ) : activities.length === 0 ? (
          <View className="py-4 items-center justify-center">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-400">No client activity yet. Invitations, payments received and variation decisions appear here.</Text>
          </View>
        ) : (
          activities.map((a, i) => {
            const props = getIconProps(a.kind);
            const pName = a.projectName;
            return (
              <ActivityRow 
                key={a.id || i}
                action={a.action || 'Unknown Action'} 
                project={pName} 
                time={getTimeAgo(a.at)} 
                iconFamily={props.iconFamily} 
                iconName={props.iconName} 
                iconColor={props.iconColor} 
              />
            );
          })
        )}
      </View>
    </View>
  );
};
