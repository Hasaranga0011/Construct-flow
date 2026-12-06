import { DashboardDetailLink } from '@/components/dashboard/DashboardDetailLink';
import { DashboardContent, DashboardHero, DashboardActions, DashboardSectionHeading } from '@/components/dashboard/DashboardLayout';
import { useRouter } from 'expo-router';
// Modified for Expo Go mobile compatibility
// Modified for Expo Go mobile compatibility
import React, { useEffect, useState, useCallback } from 'react';
import { View, Text } from 'react-native';
import { LoadingState, ErrorState } from '@/components/ui';
import { TopNav } from '@/components/common/TopNav';
import { SearchInput } from '@/components/common/SearchInput';
import { StatCard } from '../../components/common/StatCard';
import { CostTimelineChart } from '../../components/dashboard/CostTimelineChart';
import { DelayRiskPanel } from '../../components/dashboard/DelayRiskPanel';
import { ActiveProjectsTable } from '../../components/dashboard/ActiveProjectsTable';
import { RecentAlertsPanel } from '../../components/dashboard/RecentAlertsPanel';
import { NewProjectModal } from '../../components/dashboard/NewProjectModal';
import { supabase } from '../../lib/supabase';
import { AnimatedCard } from '../../components/common/AnimatedCard';
import { useRealtimeStats } from '../../hooks/useRealtimeStats';
import { useResponsive } from '../../hooks/useResponsive';
import { todayKey } from '@/services/workerData';
import { loadLiveProjects } from '@/services/dashboardData';
import SiteStatusBoard from '@/components/dashboard/SiteStatusBoard';

export default function DashboardScreen() {
  const { isMobile } = useResponsive();
  const router = useRouter();
  const [stats, setStats] = useState({
    activeProjects: 0,
    workersOnSite: 0,
    lowStockAlerts: 0,
    totalBudget: 0,
    totalSpent: 0,
  });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const [isModalVisible, setModalVisible] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [currentUserId, setCurrentUserId] = useState<string | undefined>();

  const loadStats = useCallback(async () => {
    try {
      setError('');
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session) return;

      const userId = sessionData.session.user.id;
      setCurrentUserId(userId);

      // This PM's live projects (not completed, cancelled, archived or test), same rule as the charts.
      const liveProjects = await loadLiveProjects(userId);
      const assignedProjectIds = liveProjects.map(p => p.id);

      const activeProjectsCount = liveProjects.length;
      const totalBudget = liveProjects.reduce((sum, item) => sum + (Number(item.total_budget) || 0), 0);
      const totalSpent = liveProjects.reduce((sum, item) => sum + (Number(item.spent_cost) || 0), 0);
      let lowStockAlerts = 0;
      let labourCount = 0;

      if (assignedProjectIds.length > 0) {
        const sites = await supabase.from('sites').select('id').in('project_id', assignedProjectIds);
        if (sites.error) throw sites.error;
        const siteIds = (sites.data || []).map(site => site.id);
        const [materialsReq, attReq] = await Promise.all([
          supabase.from('materials').select('current_stock, minimum_threshold').in('project_id', assignedProjectIds),
          siteIds.length ? supabase.from('attendance').select('id', { count: 'exact', head: true }).in('site_id', siteIds).eq('date', todayKey()).not('check_in_time', 'is', null).is('check_out_time', null) : Promise.resolve({count:0,error:null})
        ]);
        if (materialsReq.error) throw materialsReq.error;
        lowStockAlerts = (materialsReq.data || []).filter(m => m.current_stock != null && m.minimum_threshold != null && Number(m.current_stock) < Number(m.minimum_threshold)).length;
        if (attReq.error) throw attReq.error;
        labourCount = attReq.count || 0;
      }

      setStats({
        activeProjects: activeProjectsCount,
        workersOnSite: labourCount,
        lowStockAlerts: lowStockAlerts,
        totalBudget: totalBudget,
        totalSpent: totalSpent,
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to load dashboard data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadStats(); }, [loadStats, refreshTrigger]);
  // Broad Realtime: catches attendance, materials, milestones changes.
  useRealtimeStats(loadStats);

  // Targeted Realtime: fires when a new project is assigned to this PM.
  useEffect(() => {
    if (!currentUserId) return;
    const channel = supabase
      .channel(`pm-projects:${currentUserId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'projects',
        filter: `pm_id=eq.${currentUserId}`,
      }, () => loadStats())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [currentUserId, loadStats]);




  const handleProjectCreated = () => {
    setModalVisible(false);
    // Incrementing this triggers useEffect here and in ActiveProjectsTable
    setRefreshTrigger(prev => prev + 1);
  };

  const formatCurrency = (amount: number) => {
    if (amount >= 1000000) return `Rs. ${(amount / 1000000).toFixed(1)}M`;
    if (amount >= 1000) return `Rs. ${(amount / 1000).toFixed(1)}K`;
    return `Rs. ${amount}`;
  };

  return (
    <View className="flex-1 bg-brand-light dark:bg-slate-950">
      <TopNav
        title="Project Manager Dashboard"
        actionLabel="+ New Project"
        onActionPress={() => setModalVisible(true)}
      />

      {loading ? (
        <View className="flex-1 items-center justify-center">
          <LoadingState message="Loading your project overview…" />
        </View>
      ) : error ? <ErrorState message={error} onRetry={() => { setLoading(true); void loadStats(); }} /> : (
        <DashboardContent>
          <DashboardHero eyebrow="Project management" title="Project overview" description="Progress, budgets and outstanding work across your assigned projects." icon="business-outline" />
          <View style={{ flexDirection: isMobile ? 'column' : 'row', justifyContent: isMobile ? 'flex-start' : 'space-between', alignItems: isMobile ? 'flex-start' : 'center', marginBottom: 24, gap: isMobile ? 12 : 0, zIndex: 50, elevation: 50 }}>
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-lg font-bold text-slate-900 dark:text-white">Portfolio overview</Text>

            <SearchInput
              placeholder="Search projects..."
              value={searchQuery}
              onChangeText={setSearchQuery}
              className={isMobile ? "w-full" : "w-80"}
              config={{
                table: 'projects',
                searchColumn: 'name',
                secondaryColumn: 'location',
                titleColumn: 'name',
                subtitleColumn: 'location',
                routePrefix: '/pm/projects/',
                filterColumn: 'pm_id',
                filterValue: currentUserId
              }}
              entityLabel="projects"
            />
          </View>

          {/* Top Stat Cards Row */}
          <View style={isMobile ? { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginBottom: 16 } : { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 24, gap: 16 }}>
            <AnimatedCard delay={100} style={isMobile ? { width: '48%', marginBottom: 16 } : { flex: 1 }}>
              <StatCard onPress={() => router.push('/pm/projects')} 
                label="Active Projects"
                value={stats.activeProjects.toString()}
                indicatorText="Live tracking"
                indicatorType="success"
                colorScheme="blue"
                fullWidth
              />
            </AnimatedCard>
            <AnimatedCard delay={200} style={isMobile ? { width: '48%', marginBottom: 16 } : { flex: 1 }}>
              <StatCard onPress={() => router.push('/pm/labour')} 
                label="Workers On Site"
                value={stats.workersOnSite.toString()}
                indicatorText="Currently checked in"
                colorScheme="emerald"
                fullWidth
              />
            </AnimatedCard>
            <AnimatedCard delay={300} style={isMobile ? { width: '48%', marginBottom: 16 } : { flex: 1 }}>
              <StatCard onPress={() => router.push('/pm/materials')} 
                label="Low Stock Alerts"
                value={stats.lowStockAlerts.toString()}
                indicatorText="Requires ordering"
                indicatorType={stats.lowStockAlerts > 0 ? "danger" : "success"}
                colorScheme="amber"
                fullWidth
              />
            </AnimatedCard>
            <AnimatedCard delay={400} style={isMobile ? { width: '48%', marginBottom: 16 } : { flex: 1 }}>
              <StatCard onPress={() => router.push('/pm/projects')} 
                label="Budget Used"
                value={formatCurrency(stats.totalSpent)}
                indicatorText={stats.totalBudget > 0 ? `${Math.round(stats.totalSpent / stats.totalBudget * 100)}% of ${formatCurrency(stats.totalBudget)} budgets` : 'No active budgets'}
                indicatorType={stats.totalBudget > 0 && stats.totalSpent > stats.totalBudget ? 'danger' : 'neutral'}
                colorScheme="purple"
                fullWidth
              />
            </AnimatedCard>
          </View>

          {currentUserId ? <>
            <DashboardSectionHeading title="Site status today" description="Your projects' progress against plan, budget use, next milestone and today's site activity." icon="construct-outline" />
            <SiteStatusBoard pmId={currentUserId} projectRoute="/pm/projects" />
          </> : null}

          <DashboardActions actions={[
            { label: 'Manage Expenses', description: 'Review and add costs for your projects', icon: 'receipt-outline', onPress: () => router.push('/pm/expenses') },
            { label: 'Project workspace', description: 'Progress, people and project details', icon: 'business-outline', onPress: () => router.push('/pm/projects') },
            { label: 'Materials & orders', description: 'Stock levels and purchasing', icon: 'cube-outline', onPress: () => router.push('/pm/materials') },
            { label: 'Attendance & payroll', description: 'Review your team’s working records', icon: 'people-outline', onPress: () => router.push('/pm/payroll') },
          ]} />
          <DashboardSectionHeading title="Performance & planning" description="Budget visibility and the signals that need your attention." icon="analytics-outline" />
          {/* Center Row: Chart & Delay Risk */}
          <View style={{ flexDirection: isMobile ? 'column' : 'row', gap: 24, marginBottom: 24 }}>
            {/* Main Content Area (Chart) */}
            <View style={{ width: isMobile ? '100%' : undefined, flex: isMobile ? undefined : 2, minWidth: 0 }}>
              <DashboardDetailLink href="/pm/projects" label="project cost history" interactive><CostTimelineChart pmId={currentUserId} /></DashboardDetailLink>
            </View>

            {/* Side Panel (Delay Risk) */}
            <View style={{ width: isMobile ? '100%' : undefined, flex: isMobile ? undefined : 1, minWidth: 0 }}>
              <DashboardDetailLink href="/pm/projects" label="project risk" interactive><DelayRiskPanel pmId={currentUserId} /></DashboardDetailLink>
            </View>
          </View>

          <DashboardSectionHeading title="Your project workspace" description="Current projects and recent updates from your team." icon="layers-outline" />
          {/* Bottom Row: Active Projects & Recent Alerts */}
          <View style={{ flexDirection: isMobile ? 'column' : 'row', gap: 24, paddingBottom: 24 }}>
            <View style={{ width: isMobile ? '100%' : undefined, flex: isMobile ? undefined : 2, minWidth: 0 }}>
              <DashboardDetailLink href="/pm/projects" label="project register" interactive><ActiveProjectsTable refreshTrigger={refreshTrigger} searchQuery={searchQuery} pmId={currentUserId} /></DashboardDetailLink>
            </View>

            <View style={{ width: isMobile ? '100%' : undefined, flex: isMobile ? undefined : 1, minWidth: 0 }}>
              <DashboardDetailLink href="/pm/notifications" label="notifications" interactive><RecentAlertsPanel pmId={currentUserId} /></DashboardDetailLink>
            </View>
          </View>

        </DashboardContent>
      )}

      <NewProjectModal
        visible={isModalVisible}
        onClose={() => setModalVisible(false)}
        onSuccess={handleProjectCreated}
      />
    </View>
  );
}
