// campusride-mobile/src/screens/admin/AdminDashboardScreen.jsx
import React, { useEffect, useState } from 'react';
import {
  ScrollView, View, Text, StyleSheet, RefreshControl,
  TouchableOpacity, Alert, Share,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAdminStore } from '../../store/adminStore';
import { useAuth } from '../../context/AuthContext';
import { StatCard } from '../../components/admin/StatCard';
import { SimpleLineChart } from '../../components/admin/SimpleLineChart';
import { AdminHeader } from '../../components/admin/AdminHeader';
import { apiClient } from '../../services/api';

export function AdminDashboardScreen({ navigation }) {
  const { stats, fetchStats, loading, error } = useAdminStore();
  const { user, logout, refreshUser } = useAuth();
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    fetchStats();
  }, []);

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refreshUser?.().catch(() => {}), fetchStats()]);
    setRefreshing(false);
  };

  const handleExportData = async (type = 'users') => {
    try {
      const res = await apiClient.get(`/admin/export/${type}`);
      const dataStr = JSON.stringify(res.data?.data || [], null, 2);
      Alert.alert(
        'Data Export Ready',
        `Exported ${res.data?.count || 0} ${type} records.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Share / Save',
            onPress: () => Share.share({ message: dataStr, title: `CampusRide_${type}_Export.json` })
          }
        ]
      );
    } catch (err) {
      Alert.alert('Export Failed', err.message);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#007F73" />}
        showsVerticalScrollIndicator={false}
      >
        {/* Header with Top-Right 3-Lines Menu */}
        <AdminHeader
          badge="CAMPUS OPERATIONS"
          title="Admin Dashboard"
          rightElement={
            <TouchableOpacity
              style={styles.refreshBtn}
              onPress={onRefresh}
              activeOpacity={0.7}
            >
              <Text style={styles.refreshBtnText}>⟳ Refresh</Text>
            </TouchableOpacity>
          }
        />

        {(error || (user?.role === 'admin' && user?.adminAuthorized === false)) ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorTitle}>
              {error?.status === 403 || user?.adminAuthorized === false
                ? '⚠️ Administrator Authorization Required (403)'
                : `⚠️ Unable to Load Dashboard${error?.status ? ` (${error.status})` : ''}`}
            </Text>
            <Text style={styles.errorText}>
              {error?.status === 403 || user?.adminAuthorized === false
                ? `${error?.message || 'Your account has role "admin" but lacks an active Admin record or required permissions in MongoDB.'}\nRun migrate_legacy_admins.js --apply on the server DB or assign Admin permissions.`
                : (error?.message || 'Could not fetch live admin statistics.')}
            </Text>
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
              <TouchableOpacity style={styles.errorRetryBtn} onPress={onRefresh}>
                <Text style={styles.errorRetryText}>Retry</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.errorLogoutBtn} onPress={logout}>
                <Text style={styles.errorLogoutText}>Sign Out</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {/* ── Stat Cards ─────────────────────────── */}
        <View style={styles.grid}>
          <StatCard label="Total Users"    value={stats?.totalUsers}    color="#007F73" />
          <StatCard label="Active Rides"   value={stats?.activeRides}   color="#3b82f6" />
          <StatCard label="Pending KYC"    value={stats?.pendingKyc}    color="#f59e0b" />
          <StatCard label="Pending Colleges" value={stats?.pendingColleges || 0} color="#00E5FF" onPress={() => navigation.navigate('More', { screen: 'AdminColleges' })} />
          <StatCard label="Total Rides"    value={stats?.totalRides}    color="#8b5cf6" />
          <StatCard label="Open Incidents" value={stats?.openIncidents} color="#f97316" />
        </View>

        {/* ── Rides over last 7 days ──────────────── */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Rides — Last 7 Days</Text>
          <Text style={styles.sectionSub}>Daily ride frequency</Text>
        </View>
        <SimpleLineChart data={stats?.ridesPerDay ?? []} color="#007F73" />

        {/* ── New signups over last 7 days ─────────── */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>New Signups — Last 7 Days</Text>
          <Text style={styles.sectionSub}>Campus user onboarding</Text>
        </View>
        <SimpleLineChart data={stats?.signupsPerDay ?? []} color="#3b82f6" />

        {/* ── Quick Actions ───────────────────────── */}
        <Text style={styles.sectionTitle}>Quick Actions</Text>
        <View style={styles.actions}>
          <TouchableOpacity
            style={[styles.actionBtn, { borderColor: '#007F73' }]}
            onPress={() => navigation.navigate('More', { screen: 'Broadcast' })}
          >
            <Text style={[styles.actionText, { color: '#007F73' }]}>📢 Broadcast Push</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.actionBtn, { borderColor: '#3b82f6' }]}
            onPress={() => handleExportData('users')}
          >
            <Text style={[styles.actionText, { color: '#3b82f6' }]}>⬇ Export CSV / JSON</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.actionBtn, { borderColor: '#f59e0b' }]}
            onPress={() => navigation.navigate('KYC')}
          >
            <Text style={[styles.actionText, { color: '#f59e0b' }]}>🪪 Review Pending KYC</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.actionBtn, { borderColor: '#27C7B5' }]}
            onPress={() => navigation.navigate('More', { screen: 'AdminCommunity' })}
          >
            <Text style={[styles.actionText, { color: '#27C7B5' }]}>🏫 Campus Community</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.actionBtn, { borderColor: '#8b5cf6' }]}
            onPress={() => navigation.navigate('More', { screen: 'AuditLogs' })}
          >
            <Text style={[styles.actionText, { color: '#8b5cf6' }]}>🛡️ View Audit Trail</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#0B1623',
  },
  container: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
    paddingTop: 8,
  },
  headerBadge: {
    color: '#007F73',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    marginBottom: 2,
  },
  title: {
    color: '#ffffff',
    fontSize: 24,
    fontWeight: '900',
    letterSpacing: 0.3,
  },
  refreshBtn: {
    backgroundColor: '#161b22',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#30363d',
  },
  refreshBtnText: {
    color: '#007F73',
    fontSize: 12,
    fontWeight: '700',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  sectionHeader: {
    marginBottom: 8,
  },
  sectionTitle: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '800',
    marginBottom: 4,
  },
  sectionSub: {
    color: '#8b949e',
    fontSize: 11,
    marginBottom: 6,
  },
  errorBanner: {
    backgroundColor: 'rgba(239,68,68,0.12)',
    borderWidth: 1,
    borderColor: '#ef4444',
    borderRadius: 12,
    padding: 14,
    marginBottom: 16,
  },
  errorTitle: {
    color: '#fca5a5',
    fontSize: 13.5,
    fontWeight: '800',
    marginBottom: 4,
  },
  errorText: {
    color: '#fecaca',
    fontSize: 12,
    lineHeight: 17,
  },
  errorRetryBtn: {
    backgroundColor: '#007F73',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
  },
  errorRetryText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '800',
  },
  errorLogoutBtn: {
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: '#475569',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
  },
  errorLogoutText: {
    color: '#e2e8f0',
    fontSize: 12,
    fontWeight: '700',
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 8,
  },
  actionBtn: {
    width: '48%',
    backgroundColor: '#0d1117',
    borderWidth: 1.5,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
