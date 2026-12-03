import React, { useState, useCallback, useEffect } from 'react';
import {
  View, Text, StyleSheet, ScrollView, RefreshControl,
  TouchableOpacity, ActivityIndicator, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../context/ThemeContext';
import TopHeader from '../components/TopHeader';
import * as api from '../services/api';
import { colors, radius } from '../theme';

export default function RewardsScreen({ navigation }) {
  const { isDark } = useTheme();
  const [rewards, setRewards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [claimingId, setClaimingId] = useState(null);

  const loadRewards = useCallback(async (isPull = false) => {
    if (isPull) setRefreshing(true);
    else setLoading(true);
    try {
      const data = await api.getMyRewards();
      setRewards(Array.isArray(data?.rewards) ? data.rewards : []);
    } catch (err) {
      console.log('Rewards fetch note:', err?.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadRewards(false);
  }, [loadRewards]);

  useFocusEffect(
    useCallback(() => {
      loadRewards(false);
    }, [loadRewards])
  );

  const handleClaim = async (rw) => {
    const id = rw.id || rw._id;
    if (!id || rw.claimed) return;
    setClaimingId(id);
    try {
      const res = await api.claimMyReward(id);
      const updated = res?.reward;
      if (updated) {
        setRewards((prev) => prev.map((r) => (String(r.id || r._id) === String(id) ? updated : r)));
      }
      Alert.alert('Reward Claimed!', res?.message || 'Reward is now marked claimed in your account.');
    } catch (err) {
      Alert.alert('Could Not Claim', err?.message || 'Please try again.');
    } finally {
      setClaimingId(null);
    }
  };

  const claimedCount = rewards.filter((r) => r.claimed).length;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: isDark ? colors.bg : '#F4F7FA' }]} edges={['top']}>
      <TopHeader title="Campus Rewards" subtitle="Your Account Perks & Offers" showBack={true} />

      {loading && rewards.length === 0 ? (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color={colors.accent} />
        </View>
      ) : rewards.length === 0 ? (
        <ScrollView
          contentContainerStyle={styles.centerContainer}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => loadRewards(true)} tintColor={colors.accent} />}
        >
          <View style={[
            styles.iconCircle,
            {
              backgroundColor: isDark ? 'rgba(0, 127, 115, 0.16)' : '#E6F5F3',
              borderColor: isDark ? '#007F73' : '#99D5CE',
            },
          ]}>
            <Text style={{ fontSize: 44 }}>🎁</Text>
          </View>
          <Text style={[styles.title, { color: isDark ? '#F8FAFC' : '#102A43' }]}>
            Campus Rewards
          </Text>
          <Text style={[styles.subtitle, { color: isDark ? '#94a3b8' : '#64748b' }]}>
            No active rewards right now. Rewards, ride vouchers, and milestone perks granted to your account will appear here!
          </Text>
          <View style={[
            styles.badgeCard,
            {
              backgroundColor: isDark ? '#142536' : '#ffffff',
              borderColor: isDark ? '#223A54' : '#D1DCE8',
            },
          ]}>
            <Text style={{ fontSize: 18 }}>✨</Text>
            <Text style={{ color: colors.accent, fontSize: 13, fontWeight: '700' }}>
              Pull down to refresh your rewards
            </Text>
          </View>
        </ScrollView>
      ) : (
        <ScrollView
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => loadRewards(true)} tintColor={colors.accent} />}
        >
          <View style={[
            styles.summaryBanner,
            {
              backgroundColor: isDark ? '#142536' : '#FFFFFF',
              borderColor: isDark ? '#223A54' : '#D1DCE8',
            },
          ]}>
            <View>
              <Text style={[styles.summaryTitle, { color: isDark ? '#F8FAFC' : '#102A43' }]}>
                {rewards.length} Active {rewards.length === 1 ? 'Reward' : 'Rewards'}
              </Text>
              <Text style={{ color: isDark ? '#94a3b8' : '#64748b', fontSize: 12, marginTop: 2 }}>
                {claimedCount} claimed • {rewards.length - claimedCount} ready to claim
              </Text>
            </View>
            <Text style={{ fontSize: 28 }}>🎁</Text>
          </View>

          {rewards.map((rw) => {
            const rid = rw.id || rw._id;
            const isClaiming = claimingId === rid;
            return (
              <View
                key={String(rid)}
                style={[
                  styles.rewardCard,
                  {
                    backgroundColor: isDark ? '#142536' : '#FFFFFF',
                    borderColor: rw.claimed ? '#007F73' : (isDark ? '#223A54' : '#D1DCE8'),
                  },
                ]}
              >
                <View style={styles.cardHeader}>
                  <View style={[styles.cardIconBox, { backgroundColor: isDark ? '#0B1623' : '#E6F5F3' }]}>
                    <Text style={{ fontSize: 24 }}>{rw.icon || '🎁'}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.cardTitle, { color: isDark ? '#F8FAFC' : '#102A43' }]}>{rw.title}</Text>
                    <Text style={styles.scopeLabel}>
                      {rw.targetType === 'user' ? 'Personal Reward' : rw.targetType === 'college' ? 'College Offer' : 'Campus-Wide Perk'}
                      {rw.expiresAt ? ` • Expires ${new Date(rw.expiresAt).toLocaleDateString('en-IN')}` : ''}
                    </Text>
                  </View>
                  {rw.valueLabel ? (
                    <View style={styles.valueBadge}>
                      <Text style={styles.valueBadgeText}>{rw.valueLabel}</Text>
                    </View>
                  ) : null}
                </View>

                {rw.description ? (
                  <Text style={[styles.cardDesc, { color: isDark ? '#CBD5E1' : '#334E68' }]}>{rw.description}</Text>
                ) : null}

                {rw.promoCode ? (
                  <View style={[styles.codeBox, { backgroundColor: isDark ? '#0B1623' : '#F1F5F9', borderColor: isDark ? '#223A54' : '#CBD5E1' }]}>
                    <Text style={{ color: isDark ? '#94a3b8' : '#475569', fontSize: 11, fontWeight: '700' }}>CODE</Text>
                    <Text style={styles.codeTxt} selectable>{rw.promoCode}</Text>
                  </View>
                ) : null}

                <View style={styles.cardFooter}>
                  {rw.claimed ? (
                    <View style={styles.claimedPill}>
                      <Text style={styles.claimedPillText}>✓ Claimed</Text>
                    </View>
                  ) : (
                    <TouchableOpacity
                      style={styles.claimBtn}
                      onPress={() => handleClaim(rw)}
                      disabled={isClaiming}
                    >
                      {isClaiming
                        ? <ActivityIndicator color="#ffffff" size="small" />
                        : <Text style={styles.claimBtnText}>Claim Reward</Text>}
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            );
          })}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  centerContainer: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 28 },
  iconCircle: { width: 90, height: 90, borderRadius: 45, borderWidth: 1.5, justifyContent: 'center', alignItems: 'center', marginBottom: 20 },
  title: { fontSize: 22, fontWeight: '800', marginBottom: 8, textAlign: 'center' },
  subtitle: { fontSize: 14, textAlign: 'center', lineHeight: 22, maxWidth: 320, marginBottom: 28 },
  badgeCard: { borderRadius: radius.lg, borderWidth: 1, paddingVertical: 14, paddingHorizontal: 22, flexDirection: 'row', alignItems: 'center', gap: 10 },
  listContent: { padding: 16, paddingBottom: 40 },
  summaryBanner: { borderRadius: 14, borderWidth: 1, padding: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  summaryTitle: { fontSize: 16, fontWeight: '800' },
  rewardCard: { borderRadius: 14, borderWidth: 1.2, padding: 14, marginBottom: 12 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardIconBox: { width: 44, height: 44, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  cardTitle: { fontSize: 15, fontWeight: '800' },
  scopeLabel: { color: '#007F73', fontSize: 11, fontWeight: '700', marginTop: 2 },
  valueBadge: { backgroundColor: '#007F73', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  valueBadgeText: { color: '#ffffff', fontSize: 11, fontWeight: '800' },
  cardDesc: { fontSize: 13, lineHeight: 19, marginTop: 10 },
  codeBox: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderRadius: 10, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8, marginTop: 10 },
  codeTxt: { color: '#00A896', fontSize: 14, fontWeight: '900', letterSpacing: 1 },
  cardFooter: { marginTop: 12, alignItems: 'flex-end' },
  claimBtn: { backgroundColor: '#007F73', borderRadius: 10, paddingHorizontal: 16, paddingVertical: 9 },
  claimBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '800' },
  claimedPill: { backgroundColor: 'rgba(0, 127, 115, 0.16)', borderRadius: 999, borderWidth: 1, borderColor: '#007F73', paddingHorizontal: 12, paddingVertical: 6 },
  claimedPillText: { color: '#00A896', fontSize: 12, fontWeight: '800' },
});
