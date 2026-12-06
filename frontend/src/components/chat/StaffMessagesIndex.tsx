import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, TextInput } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { TopNav } from '@/components/common/TopNav';
import { Link } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { isLiveProject } from '../../services/dashboardData';
import { messageTab } from './StaffMessagesThread';

type Project = { id: string; name: string; status?: string | null; is_test?: boolean | null };
type Message = { id: string; project_id: string; message_text?: string | null; created_at: string; sender_id: string; sender_role?: string; receiver_role?: string; receiver_id?: string; read_at?: string | null; is_read?: boolean };

export default function StaffMessagesIndex({ basePath }: { basePath: string }) {
  const { user, role } = useAuth();
  const [projects, setProjects] = useState<Project[]>([]);
  const [latestMessages, setLatestMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user || !role) return;
    let isMounted = true;

    const loadData = async () => {
      setLoading(true);
      setError(null);
      try {
        let projectIds: string[] = [];
        let fetchedProjects: Project[] = [];

        if (role === 'super_admin' || role === 'admin') {
          const { data, error } = await (supabase as any).from('projects').select('id, name, status, is_test').order('created_at', { ascending: false });
          if (error) throw error;
          fetchedProjects = ((data || []) as Project[]).filter(p => Boolean(p.id && p.name));
        } else if (role === 'pm') {
          const { data, error } = await (supabase as any).from('projects').select('id, name, status, is_test').eq('pm_id', user.id).order('created_at', { ascending: false });
          if (error) throw error;
          fetchedProjects = ((data || []) as Project[]).filter(p => Boolean(p.id && p.name));
        } else if (role === 'site_manager') {
          const { data: smSites, error: smError } = await supabase.from('site_manager_sites').select('project_id, projects(id, name, status, is_test)').eq('site_manager_id', user.id);
          if (smError) throw smError;
          fetchedProjects = (smSites || []).map(s => s.projects) as any;
        } else if (role === 'worker') {
          // site_workers.worker_id holds the worker record id (older rows hold the profile id).
          const { data: records } = await supabase.from('workers').select('id').eq('user_id', user.id);
          const workerIds = [user.id, ...(records || []).map(r => r.id).filter(Boolean)];
          const { data: wSites, error: wError } = await supabase.from('site_workers').select('project_id, projects(id, name, status, is_test)').in('worker_id', workerIds);
          if (wError) throw wError;
          const wMap = new Map();
          (wSites || []).forEach(w => { if (w.projects) wMap.set(w.project_id, w.projects); });
          fetchedProjects = Array.from(wMap.values());
        } else if (role === 'supplier') {
          const { data: sOrders, error: sError } = await supabase.from('purchase_orders').select('project_id, projects(id, name, status, is_test)').eq('supplier_id', user.id);
          if (sError) throw sError;
          const pMap = new Map();
          (sOrders || []).forEach(o => { if (o.projects) pMap.set(o.project_id, o.projects); });
          fetchedProjects = Array.from(pMap.values());
        }

        // Test projects never have real conversations; drop rows whose project could not be read.
        fetchedProjects = fetchedProjects.filter(p => p && p.id && p.name && !p.is_test);
        projectIds = fetchedProjects.map(p => p.id);
        
        let messageData: Message[] = [];
        if (projectIds.length > 0) {
            const { data, error: msgError } = await supabase
              .from('client_messages')
              .select('id, project_id, message_text, content, message, created_at, sender_id, sender_role, receiver_role, receiver_id, is_read, read_at')
              .in('project_id', projectIds)
              .order('created_at', { ascending: false })
              .limit(500);
          if (msgError) throw msgError;
          messageData = (data as any) || [];
        }

        if (isMounted) {
          setProjects(fetchedProjects);
          setLatestMessages(messageData);
        }
      } catch (err: any) {
        if (isMounted) setError(err.message || 'Failed to load.');
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadData();

    const channel = supabase
      .channel(`staff-msgs-${user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'client_messages' }, () => {
        loadData();
      })
      .subscribe();

    return () => {
      isMounted = false;
      supabase.removeChannel(channel);
    };
  }, [user, role]);

  const [search, setSearch] = useState('');
  const myRole = role === 'admin' ? 'super_admin' : String(role || '');
  const conversations = useMemo(() => {
    const term = search.trim().toLowerCase();
    return projects
      .map(project => {
        // Only the group chat and this role's own private chat with the client.
        const mine = latestMessages.filter(m => m.project_id === project.id && messageTab(m as any, myRole) !== null);
        const last = mine[0];
        const unread = mine.filter(m => m.sender_role === 'client' && !m.is_read && !m.read_at).length;
        const preview = last ? (last.message_text || (last as any).content || (last as any).message || 'Message') : '';
        return { project, last, unread, preview, closed: !isLiveProject(project) };
      })
      // Closed (completed / archived) projects stay only when they hold a conversation.
      .filter(c => !c.closed || c.last)
      .filter(c => !term || c.project.name.toLowerCase().includes(term) || c.preview.toLowerCase().includes(term))
      // Unread first, then the most recent conversation, then projects with no messages yet.
      .sort((a, b) => (b.unread > 0 ? 1 : 0) - (a.unread > 0 ? 1 : 0)
        || String(b.last?.created_at || '').localeCompare(String(a.last?.created_at || ''))
        || a.project.name.localeCompare(b.project.name));
  }, [projects, latestMessages, search, myRole]);

  const when = (iso?: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    const today = new Date();
    return d.toDateString() === today.toDateString()
      ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  };

  return (
    <View className="flex-1 bg-brand-light dark:bg-[#0F172A]">
      <TopNav title="Client Messages" showAction={false} />
      <ScrollView keyboardShouldPersistTaps="handled" className="flex-1 p-6" showsVerticalScrollIndicator={false}>
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-2xl font-bold text-brand-text dark:text-white mb-6">Client Conversations</Text>
        {loading ? (
          <ActivityIndicator size="large" color="#F97316" />
        ) : error ? (
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-500">{error}</Text>
        ) : projects.length === 0 ? (
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500 dark:text-gray-400">No projects found.</Text>
        ) : (
          <>
            <View className="flex-row items-center bg-white dark:bg-[#1E293B] rounded-xl border border-gray-200 dark:border-gray-700 px-4 mb-4" style={{ minHeight: 48 }}>
              <Ionicons name="search" size={18} color="#9CA3AF" />
              <TextInput maxFontSizeMultiplier={1.3}
                value={search}
                onChangeText={setSearch}
                placeholder="Search by project name or message..."
                placeholderTextColor="#9CA3AF"
                accessibilityLabel="Search conversations"
                className="flex-1 ml-3 text-base text-brand-text dark:text-white"
                style={{ minHeight: 44, outlineStyle: 'none' } as any}
              />
              {!!search && <Pressable accessibilityLabel="Clear search" onPress={() => setSearch('')} style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="close-circle" size={18} color="#9CA3AF" />
              </Pressable>}
            </View>
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-xs text-gray-500 mb-3">
              {conversations.length} {conversations.length === 1 ? 'project' : 'projects'}{search ? ` matching "${search.trim()}"` : ''}
            </Text>
            {conversations.length === 0 ? (
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500 dark:text-gray-400 py-6 text-center">{`No project matches "${search.trim()}".`}</Text>
            ) : conversations.map(({ project, last, unread, preview, closed }) => (
              <Link key={project.id} href={`${basePath}/messages/${project.id}` as any} asChild>
                <Pressable style={{ minHeight: 44, minWidth: 44 }} className="bg-white dark:bg-[#1E293B] rounded-2xl border border-gray-100 dark:border-gray-800 p-5 mb-3 flex-row items-center">
                  <View className="w-11 h-11 rounded-full bg-orange-50 dark:bg-orange-900/20 items-center justify-center mr-4">
                    <Ionicons name="person" size={20} color="#F97316" />
                  </View>
                  <View className="flex-1" style={{ minWidth: 0 }}>
                    <View className="flex-row items-center" style={{ gap: 8 }}>
                      <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-brand-text dark:text-white font-bold">{project.name}</Text>
                      {closed && <Text maxFontSizeMultiplier={1.3} className="text-[10px] font-semibold text-gray-500 bg-gray-100 px-2 py-0.5 rounded">{String(project.status || 'Closed')}</Text>}
                    </View>
                    <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`text-sm mt-1 ${unread ? 'text-brand-orange font-bold' : 'text-gray-500 dark:text-gray-400'}`}>
                      {preview || 'No messages yet'}
                    </Text>
                  </View>
                  <View className="items-end ml-3" style={{ gap: 6 }}>
                    {!!last && <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-400">{when(last.created_at)}</Text>}
                    {unread > 0 && <View className="bg-brand-orange rounded-full items-center justify-center px-1.5" style={{ minWidth: 20, height: 20 }}>
                      <Text maxFontSizeMultiplier={1.3} className="text-white text-[11px] font-bold">{unread}</Text>
                    </View>}
                  </View>
                  <Ionicons name="chevron-forward" size={20} color="#9CA3AF" style={{ marginLeft: 8 }} />
                </Pressable>
              </Link>
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );
}
