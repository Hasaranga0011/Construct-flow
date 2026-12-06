import type { ScrollView as ScrollViewHandle } from 'react-native';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, KeyboardAvoidingView, Platform, Pressable, ActivityIndicator } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { TopNav } from '@/components/common/TopNav';
import Ionicons from '@expo/vector-icons/Ionicons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { normalizeFetchError } from '../../lib/apiUrl';
import { ChatComposer } from './ChatComposer';
import { roleLabel } from '@/utils/roles';

type Message = {
  id: string;
  project_id: string;
  message_text?: string | null;
  sender_id: string;
  receiver_id: string;
  sender_role?: string | null;
  receiver_role?: string | null;
  created_at: string;
};

type Tab = 'private' | 'group';

/**
 * A message belongs to the private client chat of this role when it goes client → role or role → client,
 * and to the project group chat when it is addressed to everyone. Staff never see another role's private chat.
 */
export function messageTab(m: { sender_role?: string | null; receiver_role?: string | null; receiver_id?: string | null }, myRole: string): Tab | null {
  if (m.receiver_role === 'All' || (!m.receiver_id && !m.receiver_role)) return 'group';
  if ((m.sender_role === 'client' && m.receiver_role === myRole) || (m.sender_role === myRole && m.receiver_role === 'client')) return 'private';
  return null;
}

// Roles the client can message privately (matches the client's channel list).
const PRIVATE_ROLES = ['super_admin', 'pm', 'site_manager'];

export default function StaffMessagesThread({ threadId }: { threadId: string }) {
  const { user, role } = useAuth();
  const effectiveRole = role === 'admin' ? 'super_admin' : role;
  const scrollRef = useRef<ScrollViewHandle>(null);

  const [messages, setMessages] = useState<Message[]>([]);
  const [projectName, setProjectName] = useState('Client Conversation');
  const [clientId, setClientId] = useState<string | null>(null);
  const canPrivate = PRIVATE_ROLES.includes(String(effectiveRole));
  const [tab, setTab] = useState<Tab>(canPrivate ? 'private' : 'group');
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    if (!user || !threadId || !role) return;
    let isMounted = true;

    const loadThread = async () => {
      setLoading(true);
      setError(null);
      try {
        const projectRes = await supabase.from('projects').select('name, client_id').eq('id', threadId).single();
        if (projectRes.error) throw projectRes.error;
        if (isMounted) {
          setProjectName(projectRes.data?.name || 'Client Conversation');
          setClientId(projectRes.data?.client_id || null);
        }

        const msgRes = await supabase
          .from('client_messages')
          .select('*')
          .eq('project_id', threadId)
          .order('created_at', { ascending: true });
        if (msgRes.error) throw msgRes.error;
        if (isMounted) setMessages((msgRes.data || []) as Message[]);
      } catch (err: any) {
        if (isMounted) setError(normalizeFetchError(err).message || 'Failed to load.');
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadThread();

    const realtimeChannel = supabase
      .channel(`staff-msg:${threadId}:${effectiveRole}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'client_messages',
        filter: `project_id=eq.${threadId}`,
      }, (payload) => {
        const msg = payload.new as Message;
        const isForThisChannel = true; // Group chat accepts all messages for this project_id
        if (isForThisChannel && isMounted) {
          setMessages(current => current.some(m => m.id === msg.id) ? current : [...current, msg]);
          setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
        }
      })
      .subscribe();

    return () => {
      isMounted = false;
      supabase.removeChannel(realtimeChannel);
    };
  }, [user, threadId, role, effectiveRole, retryKey]);

  const [profiles, setProfiles] = useState<Record<string, string>>({});

  useEffect(() => {
    const fetchMissingProfiles = async () => {
      const missingIds = [...new Set(messages.map(m => m.sender_id).filter(Boolean))];
      if (missingIds.length > 0) {
        const { data } = await supabase.from('profiles').select('id, full_name').in('id', missingIds);
        if (data) {
          setProfiles(previous => {
            const next = { ...previous };
            data.forEach(p => { if (p.id) next[p.id] = p.full_name || 'Unknown'; });
            return next;
          });
        }
      }
    };
    fetchMissingProfiles();
  }, [messages]);

  useEffect(() => {
    if (messages.length > 0) {
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: false }), 50);
    }
  }, [messages]);

  const sendMessage = async () => {
    const trimmed = input.trim();
    if (!trimmed || !user || !threadId || sending) return;
    setSending(true);
    setSendError(null);
    try {
      if (tab === 'private' && !clientId) throw new Error('No client is linked to this project yet.');
      const data = await api.messages.send(tab === 'private'
        ? { project_id: threadId, sender_id: user.id, sender_role: effectiveRole || undefined, receiver_id: clientId!, content: trimmed }
        : { project_id: threadId, sender_id: user.id, sender_role: effectiveRole || undefined, receiver_role: 'All', content: trimmed });
      if (data) {
        setMessages(current => current.some(m => m.id === data.id) ? current : [...current, data as Message]);
        setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
      }
      setInput('');
    } catch (err: any) {
      setSendError(normalizeFetchError(err).message || 'Failed to send.');
    } finally {
      setSending(false);
    }
  };

  const visible = useMemo(() => messages.filter(m => messageTab(m, String(effectiveRole)) === tab), [messages, tab, effectiveRole]);
  const unreadPrivate = useMemo(() => messages.filter(m => messageTab(m, String(effectiveRole)) === 'private' && m.sender_role === 'client' && !(m as any).is_read).length, [messages, effectiveRole]);
  const myTitle = roleLabel(String(effectiveRole));

  const formatTime = (iso: string) => new Date(iso).toLocaleTimeString('en-LK', { hour: '2-digit', minute: '2-digit' });

  return (
    <KeyboardAvoidingView className="flex-1 bg-brand-light dark:bg-[#0F172A]" behavior={Platform.OS === 'web' ? undefined : Platform.OS === 'ios' ? 'padding' : 'height'}>
      <TopNav title={projectName + " Chat"} showAction={false} />
      <View className="px-4 pt-3 pb-2 bg-brand-light dark:bg-[#0F172A] border-b border-gray-100 dark:border-gray-800">
        {canPrivate && <View className="flex-row bg-gray-100 dark:bg-[#1E293B] p-1 rounded-xl self-start" style={{ gap: 4 }}>
          {([['private', 'Client (private)'], ['group', 'Project group']] as const).map(([key, label]) => (
            <Pressable key={key} onPress={() => setTab(key)} accessibilityRole="tab" accessibilityState={{ selected: tab === key }}
              style={{ minHeight: 40, paddingHorizontal: 14, justifyContent: 'center', flexDirection: 'row', alignItems: 'center' }}
              className={`rounded-lg ${tab === key ? 'bg-white dark:bg-[#0F172A] shadow-sm' : ''}`}>
              <Text maxFontSizeMultiplier={1.3} className={`text-sm font-semibold ${tab === key ? 'text-brand-orange' : 'text-gray-600 dark:text-gray-300'}`}>{label}</Text>
              {key === 'private' && unreadPrivate > 0 && tab !== 'private' && <View className="ml-2 bg-brand-orange rounded-full px-1.5" style={{ minWidth: 18, height: 18, alignItems: 'center', justifyContent: 'center' }}><Text className="text-white text-[10px] font-bold">{unreadPrivate}</Text></View>}
            </Pressable>
          ))}
        </View>}
        <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-500 mt-2">
          {tab === 'private'
            ? `Only you (${myTitle}) and the client see this conversation. The client picks "${myTitle}" in their messages to reply here.`
            : 'Everyone on this project sees the group chat: the client, admin, project manager and site manager.'}
        </Text>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" ref={scrollRef} className="flex-1 p-4" showsVerticalScrollIndicator={false}>
        {loading ? (
          <ActivityIndicator color="#F97316" className="mt-10" />
        ) : error && messages.length === 0 ? (
          <View className="bg-red-50 border border-red-200 rounded-2xl p-5 items-center mt-10">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-700 text-center">{error}</Text>
            <Pressable style={{ minHeight: 44, minWidth: 44 }} onPress={() => setRetryKey(k => k + 1)} className="bg-brand-orange px-5 py-2.5 rounded-lg mt-4">
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-bold">Retry</Text>
            </Pressable>
          </View>
        ) : visible.length === 0 ? (
          <View className="items-center py-20">
            <Ionicons name="chatbubbles-outline" size={48} color="#D1D5DB" />
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500 mt-4 text-center">
              {tab === 'private' ? (clientId ? 'No private messages with the client yet.' : 'No client is linked to this project yet.') : 'No group messages yet.'}
            </Text>
          </View>
        ) : visible.map(message => {
          const isSender = message.sender_id === user?.id;
          const senderName = isSender ? 'You' : (profiles[message.sender_id] || (message.sender_role ? roleLabel(message.sender_role) : 'Client'));
          return (
            <View key={message.id} className={`mb-4 ${isSender ? 'self-end' : 'self-start'} max-w-[80%]`}>
              <View className={`p-3 rounded-2xl ${isSender ? 'bg-brand-orange rounded-tr-sm' : 'bg-white dark:bg-[#1E293B] rounded-tl-sm shadow-sm border border-gray-100 dark:border-gray-800'}`}>
                {!isSender && (
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-[11px] font-bold text-gray-500 dark:text-gray-400 mb-1 capitalize">
                    {senderName}
                  </Text>
                )}
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={isSender ? 'text-white' : 'text-gray-800 dark:text-gray-200'}>
                  {message.message_text || (message as any).content || (message as any).message}
                </Text>
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`text-[10px] mt-1 ${isSender ? 'text-orange-100 text-right' : 'text-gray-400 text-left'}`}>{formatTime(message.created_at)}</Text>
              </View>
            </View>
          );
        })}
      </ScrollView>
      {sendError ? (
        <View className="mx-4 mb-2 px-3 py-2 bg-red-50 border border-red-200 rounded-xl flex-row items-center justify-between">
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-700 text-xs flex-1 mr-2">{sendError}</Text>
          <Pressable onPress={() => setSendError(null)} hitSlop={8}>
            <Ionicons name="close" size={16} color="#B91C1C" />
          </Pressable>
        </View>
      ) : null}
      <ChatComposer
        value={input}
        onChangeText={setInput}
        onSend={sendMessage}
        sending={sending}
        placeholder={tab === 'private' ? 'Message the client privately...' : 'Message everyone on the project...'}
      />
    </KeyboardAvoidingView>
  );
}
