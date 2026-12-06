import React, { useEffect, useState } from 'react';
import { View, ActivityIndicator, Text } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { TopNav } from '@/components/common/TopNav';
import { StatCard } from '../../components/common/StatCard';
import { ClientAccountsPanel } from '../../components/client/ClientAccountsPanel';
import { RecentClientActivity } from '../../components/client/RecentClientActivity';
import { SharedDocuments } from '../../components/client/SharedDocuments';
import { InviteClientModal } from '../../components/client/InviteClientModal';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Icon } from '@/components/ui/Icon';
import { supabase } from '../../lib/supabase';

import { useResponsive } from '../../hooks/useResponsive';
import { loadLiveProjects, receivableSummary, type ReceivableSummary } from '@/services/dashboardData';
import { todayKey } from '@/services/workerData';
import { formatMoney } from '@/utils/format';
import { useTableRealtime } from '../../hooks/useTableRealtime';
import { SearchInput } from '@/components/common/SearchInput';

export default function ClientPortalScreen() {
  const [stats, setStats] = useState({
    clients: 0,
    clientsOnLiveProjects: 0,
    clientProjects: 0,
    receivable: { dueNow: 0, dueNowCount: 0, overdue: 0, overdueCount: 0, later: 0, laterCount: 0 } as ReceivableSummary,
  });
  const [loading, setLoading] = useState(true);

  const [isModalVisible, setModalVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchClients, setSearchClients] = useState<any[]>([]);
  const { isMobile } = useResponsive();

  const { tick, lastUpdated } = useTableRealtime(['profiles', 'projects', 'client_payment_schedule', 'variation_orders', 'client_activity', 'shared_documents']);

  useEffect(() => {
    let isMounted = true;
    const loadStats = async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (!sessionData?.session) return;

        // Clients, the live projects they are on, and what they owe on the agreed payment schedule.
        const [clientsReq, live, paymentsReq] = await Promise.all([
          supabase.from('profiles').select('id, full_name, email, role').eq('role', 'client'),
          loadLiveProjects(),
          (supabase as any).from('client_payment_schedule').select('project_id, amount, status, due_date'),
        ]);
        if (clientsReq.error) throw clientsReq.error;
        const clientIds = new Set((clientsReq.data || []).map(c => c.id));
        const clientProjects = live.filter(p => p.client_id && clientIds.has(p.client_id));

        if (isMounted) {
          setSearchClients(clientsReq.data || []);
          setStats({
            clients: clientIds.size,
            clientsOnLiveProjects: new Set(clientProjects.map(p => p.client_id)).size,
            clientProjects: clientProjects.length,
            receivable: receivableSummary(paymentsReq.error ? [] : paymentsReq.data || [], new Set(clientProjects.map(p => p.id)), todayKey()),
          });
        }
      } catch (error) {
        console.warn('Failed to load client stats:', error);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadStats();
    return () => { isMounted = false; };
  }, [tick]);

  const handleInvite = () => {
    setModalVisible(false);
    // tick will naturally update if profiles is updated
  };

  return (
    <View className="flex-1 bg-brand-light">
      <TopNav
        title="Clients"
        actionLabel="+ Invite Client"
        onActionPress={() => setModalVisible(true)}
      />

      {loading ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator size="large" color="#3B82F6" />
        </View>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" className={`flex-1 ${isMobile ? 'px-4 py-4' : 'p-6'}`} showsVerticalScrollIndicator={false}>

          <View style={{ flexDirection: isMobile ? 'column' : 'row', justifyContent: isMobile ? 'flex-start' : 'space-between', alignItems: isMobile ? 'flex-start' : 'center', marginBottom: 24, gap: isMobile ? 12 : 0, zIndex: 50, elevation: 50 }}>
            <View>
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-2xl font-bold text-brand-text">All Clients</Text>
              <View className="flex-row items-center mt-1">
                <View className="w-2 h-2 rounded-full bg-green-500 mr-2" />
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-[11px] text-gray-500">Live{lastUpdated ? ` · updated ${lastUpdated.toLocaleTimeString()}` : ''}</Text>
              </View>
            </View>

            <SearchInput items={searchClients} entityLabel="clients"
              placeholder="Search clients..."
              value={searchQuery}
              onChangeText={setSearchQuery}
              className={isMobile ? "w-full" : "w-80"}
              config={{
                table: 'profiles',
                searchColumn: 'full_name',
                secondaryColumn: 'email',
                titleColumn: 'full_name',
                subtitleColumn: 'email',
                routePrefix: '/admin/users/',
                filterColumn: 'role',
                filterValue: 'client'
              }}
            />
          </View>

          {/* Top Stat Cards Row */}
          <View style={isMobile ? { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginBottom: 16 } : { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 24, marginHorizontal: -8 }}>
            <StatCard
              label="Clients"
              value={stats.clients.toString()}
              indicatorText={`${stats.clientsOnLiveProjects} on a live project`}
              indicatorType="neutral"
              icon={<Icon name="user-friends" size={16} color="#9CA3AF" />}
            />
            <StatCard
              label="Live Client Projects"
              value={stats.clientProjects.toString()}
              indicatorText="Clients can follow progress, reports and payments"
              indicatorType="neutral"
              icon={<Icon name="folder-open" size={16} color="#9CA3AF" />}
            />
            <StatCard
              label="Client Payments Due"
              value={formatMoney(stats.receivable.dueNow)}
              indicatorText={stats.receivable.overdueCount > 0
                ? `${stats.receivable.overdueCount} overdue (${formatMoney(stats.receivable.overdue)}) · follow up`
                : stats.receivable.laterCount > 0
                  ? `Nothing overdue · ${formatMoney(stats.receivable.later)} scheduled later`
                  : 'Nothing due on the payment schedule'}
              indicatorType={stats.receivable.overdueCount > 0 ? 'danger' : 'success'}
              icon={<Ionicons name="cash-outline" size={16} color={stats.receivable.overdueCount > 0 ? '#DC2626' : '#10B981'} />}
            />
          </View>

          {/* Main Content Layout */}
          <View style={isMobile ? { flexDirection: 'column', gap: 16 } : { flexDirection: 'row' }}>
            {/* Main Content Area (Client Accounts) */}
            <View style={isMobile ? { width: '100%' } : { flex: 2, marginRight: 24 }}>
              <ClientAccountsPanel refreshTrigger={tick} searchQuery={searchQuery} />
            </View>

            {/* Side Panel (Activity & Documents) */}
            <View style={isMobile ? { width: '100%', gap: 16 } : { flex: 1, flexDirection: 'column', gap: 24 }}>
              <RecentClientActivity refreshTrigger={tick} />
              <SharedDocuments refreshTrigger={tick} />
            </View>
          </View>
        </ScrollView>
      )}

      <InviteClientModal
        visible={isModalVisible}
        onClose={() => setModalVisible(false)}
        onSuccess={handleInvite}
      />
    </View>
  );
}
