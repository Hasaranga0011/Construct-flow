import React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { TopNav } from '@/components/common/TopNav';
import { NewProjectModal } from '@/components/dashboard/NewProjectModal';

/**
 * Direct link to "create project". The app has one create-project form, the same one the
 * dashboard and the Projects list open, so this route only shows that form.
 */
export default function AdminProjectsCreatePage() {
  const router = useRouter();
  return (
    <View className="flex-1 bg-brand-light">
      <TopNav title="New Project" showAction={false} />
      <NewProjectModal
        visible
        onClose={() => router.replace('/admin/projects' as any)}
        onSuccess={() => {}}
      />
    </View>
  );
}
