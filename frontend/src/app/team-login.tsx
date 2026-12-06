import { signInWithIdentifier } from '@/lib/signIn';
import React, { useState, useEffect } from 'react';
import { Platform, View, Text, TextInput, Pressable, ActivityIndicator, Image } from 'react-native';
import { Link, useRouter, useLocalSearchParams } from 'expo-router';
import { supabase } from '../lib/supabase';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import AuthPageLayout from '../components/auth/AuthPageLayout';
import Ionicons from '@expo/vector-icons/Ionicons';
import { getRememberedEmail, saveRememberedEmail, clearRememberedEmail } from '../lib/rememberedEmail';
import { loginEmailAutofill, loginPasswordAutofill } from '../lib/formAutofill';
import { setLoginPortal, clearLoginPortal } from '../lib/loginPortal';
import { useAuth } from '../context/AuthContext';
import AccessDeniedModal from '../components/auth/AccessDeniedModal';

WebBrowser.maybeCompleteAuthSession();

export default function LoginScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const router = useRouter();
  const { error: portalError, registered } = useLocalSearchParams<{ error?: string; registered?: string }>();

  // Show error or success passed via URL
  useEffect(() => {
    if (portalError === 'wrong_portal') {
      setErrorMsg('This portal is for team members only. Clients and suppliers must use the Partner Portal.');
    }
    if (registered) {
      setSuccessMsg(registered==='username'?'Username account created. Sign in with your username and password; an administrator must approve project access.':'Account created. Verify your email, then wait for administrator approval before workspace access.');
    }
  }, [portalError, registered]);

  // Account rejected by the portal gate (e.g. a Client/Supplier using Team Login).
  // The popup reads the error from AuthContext and stays until the user presses OK.
  const { portalError: gateError, clearPortalError } = useAuth();
  useEffect(() => {
    if (gateError) {
      setSuccessMsg('');
      setErrorMsg('');
      setPassword('');
      setLoading(false);
    }
  }, [gateError]);

  useEffect(() => {
    setPassword('');
    getRememberedEmail().then((saved) => {
      if (saved) {
        setEmail(saved);
        setRememberMe(true);
      }
    });
  }, []);

  const forgetEmail = async () => {
    await clearRememberedEmail();
    setEmail('');
    setPassword('');
    setRememberMe(false);
  };

  const handleLogin = async () => {
    if (!email || !password) {
      setErrorMsg('Please fill in all fields');
      return;
    }

    setLoading(true);
    setErrorMsg('');

    // Team Login only admits pm/site_manager/worker/admin accounts — enforced in AuthContext.
    await setLoginPortal('team');
    const { error } = await signInWithIdentifier(email, password);

    if (error) {
      await clearLoginPortal();
      setPassword('');
      setErrorMsg(/deactivated/i.test(error.message) ? error.message : 'Incorrect email/username or password');
      setLoading(false);
      return;
    }

    // Remember Me: email only, never the password.
    if (rememberMe) await saveRememberedEmail(email);
    else await clearRememberedEmail();
    setPassword('');

    // Auth succeeded — _layout.tsx enforces portal rules and routes to dashboard.
    // Keep loading so the user sees a spinner until _layout.tsx redirects.

  };

    const handleGoogleAuth = async () => {
    try {
      setLoading(true);
      setErrorMsg('');

      // Save selected role to local storage so it survives the OAuth redirect
      const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default;
      await AsyncStorage.setItem('pending_google_role', 'pm');
      await setLoginPortal('team');

      const redirectTo = Linking.createURL('auth/callback');
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          skipBrowserRedirect: Platform.OS !== 'web'
        },
      });

      if (error || !data?.url) throw error ?? new Error('No OAuth URL returned');

      if (Platform.OS !== 'web') {
        const res = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
        if (res.type === 'success' && res.url) {
          const url = new URL(res.url);
          const hashStr = url.hash ? url.hash.replace('#', '?') : url.search;
          const params = new URLSearchParams(hashStr);
          const accessToken = params.get('access_token');
          const refreshToken = params.get('refresh_token');
          if (accessToken && refreshToken) {
            await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
          } else {
             const code = params.get('code');
             if (code) {
               await supabase.auth.exchangeCodeForSession(code);
             }
          }
        } else if (res.type === 'cancel') {
          setErrorMsg('Google Sign-In was cancelled.');
        } else {
          setErrorMsg('Google Sign-In failed.');
        }
      }
    } catch (error: any) {
      setErrorMsg(error.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthPageLayout hero={
      <View className="bg-brand-dark relative overflow-hidden items-center justify-center"
        style={{ width: '50%', flexShrink: 0, paddingVertical: 48 }}>
        {/* Background Image with Overlay */}
        <Image
          source={{ uri: 'https://images.unsplash.com/photo-1541888086925-ebbc14b62db4?q=80&w=1200' }}
          className="absolute w-full h-full opacity-20"
          resizeMode="cover"
        />
        <View className="absolute inset-0 bg-brand-dark/90" />

        {/* Abstract Shapes */}
        <View className="absolute -top-32 -right-32 w-96 h-96 bg-brand-orange/20 rounded-full blur-3xl" />
        <View className="absolute -bottom-32 -left-32 w-96 h-96 bg-blue-500/10 rounded-full blur-3xl" />

        <View className="z-10 w-full px-8 xl:px-16 max-w-xl">
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-brand-orange font-bold tracking-widest text-sm uppercase mb-4">Construction Management Platform</Text>
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-extrabold text-5xl leading-tight mb-6">Effortlessly manage your team and operations.</Text>
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-400 text-lg leading-relaxed mb-12">Log in to access your CRM, manage your team, track materials, and oversee active projects across all your sites in real-time.</Text>

          {/* Decorative preview */}
          <View className="bg-white/10 p-6 rounded-3xl border border-white/20 backdrop-blur-md shadow-2xl">
            <View className="flex-row items-center border-b border-white/10 pb-4 mb-4">
               <View className="w-3 h-3 rounded-full bg-red-400 mr-2" />
               <View className="w-3 h-3 rounded-full bg-yellow-400 mr-2" />
               <View className="w-3 h-3 rounded-full bg-green-400" />
            </View>
            <View className="flex-row mb-4">
              <View className="flex-1 bg-white/20 h-24 rounded-xl p-4 justify-end mr-4">
                 <View className="w-8 h-2 bg-white/40 rounded-full mb-2" />
                 <View className="w-20 h-4 bg-brand-orange rounded-full" />
              </View>
              <View className="flex-1 bg-white/20 h-24 rounded-xl p-4 justify-end">
                 <View className="w-12 h-2 bg-white/40 rounded-full mb-2" />
                 <View className="w-16 h-4 bg-white rounded-full" />
              </View>
            </View>
            <View className="w-full bg-white/20 h-32 rounded-xl" />
          </View>
        </View>
      </View>
    }>
      <View className="items-center mb-10">
        {/* ── Construct Ai Logo ── */}
        <Pressable
          onPress={() => router.push('/')}
          style={[{ alignSelf: 'flex-start', width: '100%', maxWidth: 280, marginBottom: 24 }, { minHeight: 44, minWidth: 44 }]}
          accessibilityLabel="ConstructAi home"
        >
          <Image
            source={require('../../assets/images/main-logo.png')}
            style={{ width: 80, height: 80, marginBottom: 16 }}
            resizeMode="contain"
          />
        </Pressable>
        <View className="w-full">
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-3xl md:text-4xl font-extrabold text-brand-text mb-2">Team Login</Text>
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500 text-base">Enter your email and password to access your account.</Text>
        </View>
      </View>

      {successMsg ? (
        <View className="bg-green-50 p-3 rounded-lg border border-green-200 mb-6 flex-row items-center">
          <Ionicons name="checkmark-circle" size={20} color="#16A34A" style={{ marginRight: 8 }} />
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-green-700 text-sm flex-1">{successMsg}</Text>
        </View>
      ) : null}

      {errorMsg ? (
        <View className="bg-red-50 p-3.5 rounded-lg border border-red-200 mb-6">
          <View className="flex-row items-center mb-1">
            <Ionicons name="alert-circle" size={20} color="#DC2626" style={{ marginRight: 8 }} />
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-700 text-sm font-semibold flex-1">{errorMsg}</Text>
          </View>
          {errorMsg.includes('Partner Login') ? (
            <Link href="/partner-login" asChild>
              <Pressable style={{ minHeight: 40 }} className="mt-2 bg-brand-orange py-2 px-4 rounded-lg items-center">
                <Text className="text-white font-bold text-xs">Switch to Partner Login →</Text>
              </Pressable>
            </Link>
          ) : null}
        </View>
      ) : null}

      <View className="mb-5">
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-semibold text-gray-700 mb-2">Email</Text>
        <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
          className="w-full border border-gray-300 rounded-xl p-4 text-brand-text bg-gray-50 focus:border-brand-orange focus:bg-white transition-colors"
          placeholder="Email or username"
          value={email}
          onChangeText={setEmail}
          {...loginEmailAutofill}
          keyboardType="default"
          returnKeyType="next"
        />
        {rememberMe && email ? (
          <Pressable onPress={forgetEmail} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
            <Text maxFontSizeMultiplier={1.3} className="text-sm text-brand-orange">Not you? Use a different account</Text>
          </Pressable>
        ) : null}
      </View>

      <View className="mb-6">
        <View className="flex-row justify-between items-center mb-2 z-10">
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-semibold text-gray-700">Password</Text>
          <Link href="/forgot-password" asChild><Pressable style={{ minHeight: 44, minWidth: 44, justifyContent: 'center' }}>
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-medium text-brand-orange hover:underline">Forgot password?</Text>
          </Pressable></Link>
        </View>
        <View className="w-full flex-row items-center border border-gray-300 rounded-xl bg-gray-50 pr-2">
          <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
            className="flex-1 p-4 text-brand-text outline-none"
            placeholder="••••••••"
            value={password}
            onChangeText={setPassword}
            secureTextEntry={!showPassword}
            {...loginPasswordAutofill}
            returnKeyType="done"
            onSubmitEditing={handleLogin}
          />
          <Pressable style={{ minHeight: 44, minWidth: 44 }} onPress={() => setShowPassword(!showPassword)} className="p-2 cursor-pointer min-w-[44px] min-h-[44px] items-center justify-center" accessibilityLabel={showPassword ? "Hide password" : "Show password"}>
            <Ionicons name={showPassword ? "eye-off" : "eye"} size={22} color="#9CA3AF" />
          </Pressable>
        </View>
      </View>


      {/* Remember Me — now functional */}
      <Pressable style={{ minHeight: 44, minWidth: 44 }}
        onPress={() => setRememberMe(prev => !prev)}
        className="flex-row items-center mb-8"
        accessibilityRole="checkbox"
        accessibilityState={{ checked: rememberMe }}
      >
        <View
          style={{
            width: 20, height: 20, borderRadius: 5,
            borderWidth: 1.5,
            borderColor: rememberMe ? '#F97316' : '#D1D5DB',
            backgroundColor: rememberMe ? '#F97316' : '#F9FAFB',
            alignItems: 'center', justifyContent: 'center',
            marginRight: 10,
          }}
        >
          {rememberMe && <Ionicons name="checkmark" size={13} color="#fff" />}
        </View>
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-600 text-sm">Remember me</Text>
      </Pressable>

      <Pressable style={{ minHeight: 44, minWidth: 44 }}
        onPress={handleLogin}
        disabled={loading}
        className={`w-full bg-brand-orange py-4 rounded-xl items-center justify-center shadow-md hover:bg-orange-600 transition-colors ${loading ? 'opacity-70' : ''}`}
      >
        {loading ? (
          <ActivityIndicator color="white" />
        ) : (
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-bold text-lg">Log In</Text>
        )}
      </Pressable>

      <View className="flex-row items-center justify-center my-8">
        <View className="flex-1 h-px bg-gray-200" />
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="px-4 text-gray-400 font-medium text-sm">Or Login With</Text>
        <View className="flex-1 h-px bg-gray-200" />
      </View>

      <View className="flex-row mb-8">
        <Pressable style={{ minHeight: 44, minWidth: 44 }} onPress={handleGoogleAuth} className="w-full flex-row items-center justify-center py-3 border border-gray-300 rounded-xl hover:bg-gray-50 transition-colors">
          <Image
            source={{ uri: 'https://upload.wikimedia.org/wikipedia/commons/thumb/c/c1/Google_%22G%22_logo.svg/120px-Google_%22G%22_logo.svg.png' }}
            style={{ width: 20, height: 20, marginRight: 10 }}
            resizeMode="contain"
          />
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-brand-text font-semibold text-base">Continue with Google</Text>
        </Pressable>
      </View>

      <View className="flex-row flex-wrap justify-center mb-4">
        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500">Don&apos;t have an account? </Text>
        <Link href="/register?portal=team" asChild>
          <Pressable style={{ minHeight: 44, minWidth: 44 }}>
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-brand-orange font-bold hover:underline">Register Now</Text>
          </Pressable>
        </Link>
      </View>
      <AccessDeniedModal visible={!!gateError} message={gateError ?? ''} switchTo="partner" onClose={clearPortalError} />
    </AuthPageLayout>
  );
}
