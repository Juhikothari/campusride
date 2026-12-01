import React, { useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity,
  KeyboardAvoidingView, Platform, StyleSheet,
  Alert as RNAlert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';
import { Input, Btn, Alert } from '../components/UI';
import { colors, spacing, radius } from '../theme';

export default function LoginScreen({ navigation }) {
  const { loginUser } = useAuth();
  const [email,     setEmail]     = useState('');
  const [password,  setPassword]  = useState('');
  const [showPass,  setShowPass]  = useState(false);
  const [error,     setError]     = useState('');
  const [loading,   setLoading]   = useState(false);

  const submit = async (forceLogout = false) => {
    setError('');
    if (!email.trim() || !password) { setError('Please fill in all fields'); return; }
    setLoading(true);
    try {
      await loginUser(email.trim().toLowerCase(), password, { forceLogout });
    } catch (err) {
      const isDeviceConflict = err.code === 'ACTIVE_SESSION_EXISTS' ||
        (err.message && err.message.toLowerCase().includes('already logged in on another device'));

      if (isDeviceConflict) {
        setError('This account is already logged in on another device. Please log out from that device first.');
        RNAlert.alert(
          'Active Session Detected',
          'This account is already active on another device.\n\nTo prevent unauthorized access, HOGO restricts accounts to one active device at a time. Please log out from your previous device first.',
          [
            { text: 'OK', style: 'cancel' },
            {
              text: 'Log out other device & sign in here',
              style: 'destructive',
              onPress: () => submit(true)
            }
          ]
        );
      } else {
        setError(err.message || 'Login failed. Check your credentials.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 20}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        >

          {/* Logo */}
          <View style={styles.logoWrap}>
            <View style={styles.badgeWrap}>
              <Text style={styles.logoBadge}>🚗</Text>
            </View>
            <Text style={styles.logo}>
              HO<Text style={{ color: colors.accent }}>GO</Text>
            </Text>
            <Text style={styles.tagline}>Find Your Buddy</Text>
          </View>

          {/* Form card */}
          <View style={styles.card}>
            <Text style={styles.title}>Welcome back</Text>
            <Text style={styles.subtitle}>Sign in to your HOGO account</Text>

            <Alert message={error} />

            <Input
              label="College Email"
              icon="✉"
              value={email}
              onChangeText={setEmail}
              placeholder="you@college.edu.in"
              keyboardType="email-address"
              autoCapitalize="none"
              forceDark={true}
              containerStyle={{ marginTop: spacing.md }}
            />

            <Input
              label="Password"
              icon="🔒"
              value={password}
              onChangeText={setPassword}
              placeholder="Your password"
              isPassword
              forceDark={true}
            />

            <TouchableOpacity onPress={() => navigation.navigate('ForgotPassword')} style={{ alignSelf: 'flex-end', marginTop: -8, marginBottom: spacing.md }}>
              <Text style={styles.forgotLink}>Forgot password?</Text>
            </TouchableOpacity>

            <Btn label="Sign In to HOGO →" onPress={submit} loading={loading} />

            <View style={styles.dividerRow}>
              <View style={styles.dividerLine} />
              <Text style={styles.dividerLabel}>or</Text>
              <View style={styles.dividerLine} />
            </View>

            <View style={{ flexDirection: 'row', justifyContent: 'center' }}>
              <Text style={{ color: colors.text2, fontSize: 14 }}>New to HOGO? </Text>
              <TouchableOpacity onPress={() => navigation.navigate('Register')}>
                <Text style={{ color: colors.accent, fontSize: 14, fontWeight: '700' }}>Create account →</Text>
              </TouchableOpacity>
            </View>
          </View>

        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: '#07090d' },
  scroll: { flexGrow: 1, padding: spacing.lg, paddingBottom: 140 },
  logoWrap: { alignItems: 'center', marginBottom: 28 },
  badgeWrap: {
    width: 50, height: 50, borderRadius: 25,
    backgroundColor: 'rgba(245,166,35,0.1)', borderWidth: 1.5, borderColor: '#f5a623',
    alignItems: 'center', justifyContent: 'center', marginBottom: 8,
  },
  logoBadge: { fontSize: 24 },
  logo: {
    fontSize: 36,
    fontWeight: '900',
    color: '#edf0f7',
    letterSpacing: 2,
  },
  tagline: {
    color: '#8b96b0',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 6,
    lineHeight: 18,
  },
  card: {
    backgroundColor: '#101520',
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: '#212840',
    padding: spacing.xl,
  },
  title:    { color: '#edf0f7',  fontSize: 24, fontWeight: '800', marginBottom: 4 },
  subtitle: { color: '#8b96b0', fontSize: 14, marginBottom: spacing.lg },
  forgotLink: { color: '#f5a623', fontSize: 13 },
  dividerRow: { flexDirection: 'row', alignItems: 'center', marginVertical: spacing.md, gap: 10 },
  dividerLine:  { flex: 1, height: 1, backgroundColor: '#212840' },
  dividerLabel: { color: '#4e566d', fontSize: 13 },
});
