import React, { useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity,
  KeyboardAvoidingView, Platform, StyleSheet,
  Alert as RNAlert, Image,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { Input, Btn, Alert } from '../components/UI';
import { colors, spacing, radius } from '../theme';

const HOGO_LOGO = require('../../assets/hogo-logo.png');

export default function LoginScreen({ navigation }) {
  const { loginUser } = useAuth();
  const { isDark } = useTheme();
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
    <SafeAreaView style={[styles.safe, { backgroundColor: isDark ? '#171D25' : '#F7F8FA' }]} edges={['top']}>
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
              <Image source={HOGO_LOGO} style={styles.logoImg} resizeMode="contain" />
            </View>
            <Text style={[styles.tagline, { color: isDark ? '#C5D4E4' : '#435D7A' }]}>Find Your Buddy</Text>
          </View>

          {/* Form card */}
          <View style={[styles.card, { backgroundColor: isDark ? '#242D38' : '#FFFFFF', borderColor: isDark ? '#394552' : '#E5E7EB' }]}>
            <Text style={[styles.title, { color: isDark ? '#F5F5F5' : '#202B38' }]}>Welcome back</Text>
            <Text style={[styles.subtitle, { color: isDark ? '#C5D4E4' : '#435D7A' }]}>Sign in to your Hogo account</Text>

            <Alert message={error} />

            <Input
              label="College Email"
              icon="✉"
              value={email}
              onChangeText={setEmail}
              placeholder="you@college.edu.in"
              keyboardType="email-address"
              autoCapitalize="none"
              containerStyle={{ marginTop: spacing.md }}
            />

            <Input
              label="Password"
              icon="🔒"
              value={password}
              onChangeText={setPassword}
              placeholder="Your password"
              isPassword
            />

            <TouchableOpacity onPress={() => navigation.navigate('ForgotPassword')} style={{ alignSelf: 'flex-end', marginTop: -8, marginBottom: spacing.md }}>
              <Text style={styles.forgotLink}>Forgot password?</Text>
            </TouchableOpacity>

            <Btn label="Sign In to Hogo →" onPress={submit} loading={loading} />

            <View style={styles.dividerRow}>
              <View style={[styles.dividerLine, { backgroundColor: isDark ? '#394552' : '#E5E7EB' }]} />
              <Text style={[styles.dividerLabel, { color: isDark ? '#7E98B3' : '#6E849E' }]}>or</Text>
              <View style={[styles.dividerLine, { backgroundColor: isDark ? '#394552' : '#E5E7EB' }]} />
            </View>

            <View style={{ flexDirection: 'row', justifyContent: 'center' }}>
              <Text style={{ color: isDark ? '#C5D4E4' : '#435D7A', fontSize: 14 }}>New to Hogo? </Text>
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
  safe:   { flex: 1, backgroundColor: '#171D25' },
  scroll: { flexGrow: 1, padding: spacing.lg, paddingBottom: 140 },
  logoWrap: { alignItems: 'center', marginBottom: 28 },
  badgeWrap: {
    width: 96, height: 96, borderRadius: 24,
    backgroundColor: '#ffffff', borderWidth: 2, borderColor: '#FF8A32',
    alignItems: 'center', justifyContent: 'center', marginBottom: 10,
    overflow: 'hidden',
    elevation: 4,
    shadowColor: '#FF8A32',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
  },
  logoImg: { width: 84, height: 84 },
  logo: {
    fontSize: 36,
    fontWeight: '900',
    color: '#ffffff',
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
    backgroundColor: '#202B38',
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: '#394552',
    padding: spacing.xl,
  },
  title:    { color: '#ffffff',  fontSize: 24, fontWeight: '800', marginBottom: 4 },
  subtitle: { color: '#8b96b0', fontSize: 14, marginBottom: spacing.lg },
  forgotLink: { color: '#FF8A32', fontSize: 13 },
  dividerRow: { flexDirection: 'row', alignItems: 'center', marginVertical: spacing.md, gap: 10 },
  dividerLine:  { flex: 1, height: 1, backgroundColor: '#394552' },
  dividerLabel: { color: '#4e566d', fontSize: 13 },
});
