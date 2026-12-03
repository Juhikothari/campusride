// campusride-mobile/src/screens/admin/AdminRewardsScreen.jsx
import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, Alert, StyleSheet,
  ScrollView, ActivityIndicator, FlatList, Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiClient } from '../../services/api';

const REWARD_TYPES = [
  { key: 'voucher', label: 'Voucher', icon: '🎟️' },
  { key: 'points', label: 'Points', icon: '⭐' },
  { key: 'perk', label: 'Ride Perk', icon: '🎁' },
  { key: 'badge', label: 'Badge', icon: '🏆' },
];

export function AdminRewardsScreen({ navigation }) {
  const [title, setTitle] = useState('');
  const [valueLabel, setValueLabel] = useState('');
  const [promoCode, setPromoCode] = useState('');
  const [description, setDescription] = useState('');
  const [rewardType, setRewardType] = useState('voucher');
  const [targetType, setTargetType] = useState('user'); // user | college | all
  const [targetCollege, setTargetCollege] = useState('');
  const [selectedUser, setSelectedUser] = useState(null);
  const [expiresInDays, setExpiresInDays] = useState('30');

  const [users, setUsers] = useState([]);
  const [userSearch, setUserSearch] = useState('');
  const [userPickerOpen, setUserPickerOpen] = useState(false);

  const [rewards, setRewards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [rwRes, usrRes] = await Promise.all([
        apiClient.get('/admin/rewards').catch(() => ({ data: { rewards: [] } })),
        apiClient.get('/admin/users').catch(() => ({ data: { users: [] } })),
      ]);
      setRewards(rwRes.data?.rewards || []);
      const nonAdminUsers = (usrRes.data?.users || usrRes.data || []).filter((u) => u.role !== 'admin' && !u.blocked);
      setUsers(nonAdminUsers);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleGrant = async () => {
    if (!title.trim()) {
      Alert.alert('Required Field', 'Please enter a reward title.');
      return;
    }
    if (targetType === 'user' && !selectedUser) {
      Alert.alert('Select User', 'Please select a student account to receive this reward.');
      return;
    }
    if (targetType === 'college' && !targetCollege.trim()) {
      Alert.alert('Required Field', 'Please enter the target college name.');
      return;
    }

    const typeMeta = REWARD_TYPES.find((t) => t.key === rewardType) || REWARD_TYPES[2];
    setSubmitting(true);
    try {
      await apiClient.post('/admin/rewards', {
        title: title.trim(),
        valueLabel: valueLabel.trim(),
        promoCode: promoCode.trim(),
        description: description.trim(),
        rewardType,
        icon: typeMeta.icon,
        targetType,
        targetUserId: targetType === 'user' ? (selectedUser._id || selectedUser.id) : null,
        targetCollege: targetType === 'college' ? targetCollege.trim() : null,
        expiresInDays: expiresInDays.trim() ? Number(expiresInDays.trim()) : null,
      });
      Alert.alert('Reward Granted', 'Reward added and delivered to user account(s).');
      setTitle('');
      setValueLabel('');
      setPromoCode('');
      setDescription('');
      await loadData();
    } catch (err) {
      Alert.alert('Error', err.message || 'Could not create reward.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = (reward) => {
    Alert.alert('Remove Reward', `Delete "${reward.title}"?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiClient.delete(`/admin/rewards/${reward.id || reward._id}`);
            await loadData();
          } catch (err) {
            Alert.alert('Error', err.message || 'Failed to delete reward.');
          }
        },
      },
    ]);
  };

  const filteredUsers = users.filter((u) => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      String(u.name || '').toLowerCase().includes(q) ||
      String(u.email || '').toLowerCase().includes(q) ||
      String(u.college || '').toLowerCase().includes(q)
    );
  });

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.headerRow}>
          <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
            <Text style={styles.backTxt}>‹ Back</Text>
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.badge}>CAMPUS REWARDS</Text>
            <Text style={styles.title}>Grant & Manage Rewards</Text>
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionLabel}>REWARD TYPE</Text>
          <View style={styles.chipRow}>
            {REWARD_TYPES.map((t) => (
              <TouchableOpacity
                key={t.key}
                style={[styles.chip, rewardType === t.key && styles.chipActive]}
                onPress={() => setRewardType(t.key)}
              >
                <Text style={[styles.chipText, rewardType === t.key && styles.chipTextActive]}>
                  {t.icon} {t.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.sectionLabel}>TARGET AUDIENCE</Text>
          <View style={styles.chipRow}>
            {[
              { key: 'user', label: 'Specific User' },
              { key: 'college', label: 'College' },
              { key: 'all', label: 'All Students' },
            ].map((opt) => (
              <TouchableOpacity
                key={opt.key}
                style={[styles.chip, targetType === opt.key && styles.chipActive]}
                onPress={() => setTargetType(opt.key)}
              >
                <Text style={[styles.chipText, targetType === opt.key && styles.chipTextActive]}>
                  {opt.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {targetType === 'user' && (
            <TouchableOpacity style={styles.pickerBtn} onPress={() => setUserPickerOpen(true)}>
              <Text style={styles.pickerText}>
                {selectedUser
                  ? `👤 ${selectedUser.name} (${selectedUser.email})`
                  : 'Select Target Student Account ›'}
              </Text>
            </TouchableOpacity>
          )}

          {targetType === 'college' && (
            <TextInput
              style={styles.input}
              placeholder="Exact college name (e.g. RNS Institute of Technology (RNSIT))"
              placeholderTextColor="#6e7681"
              value={targetCollege}
              onChangeText={setTargetCollege}
            />
          )}

          <Text style={styles.sectionLabel}>REWARD DETAILS</Text>
          <TextInput
            style={styles.input}
            placeholder="Title (e.g. Safe Commuter Bonus)"
            placeholderTextColor="#6e7681"
            value={title}
            onChangeText={setTitle}
            maxLength={100}
          />
          <View style={styles.twoCol}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              placeholder="Value (e.g. ₹100 / 50 Pts)"
              placeholderTextColor="#6e7681"
              value={valueLabel}
              onChangeText={setValueLabel}
              maxLength={40}
            />
            <TextInput
              style={[styles.input, { flex: 1 }]}
              placeholder="Code (optional)"
              placeholderTextColor="#6e7681"
              value={promoCode}
              onChangeText={setPromoCode}
              maxLength={40}
              autoCapitalize="characters"
            />
          </View>
          <TextInput
            style={[styles.input, { minHeight: 72, textAlignVertical: 'top' }]}
            placeholder="Description / redemption note..."
            placeholderTextColor="#6e7681"
            value={description}
            onChangeText={setDescription}
            multiline
            maxLength={400}
          />
          <TextInput
            style={styles.input}
            placeholder="Valid for days (default 30, blank = no expiry)"
            placeholderTextColor="#6e7681"
            keyboardType="numeric"
            value={expiresInDays}
            onChangeText={setExpiresInDays}
          />

          <TouchableOpacity
            style={[styles.grantBtn, submitting && { opacity: 0.6 }]}
            onPress={handleGrant}
            disabled={submitting}
          >
            {submitting
              ? <ActivityIndicator color="#ffffff" size="small" />
              : <Text style={styles.grantBtnText}>🎁 Add & Deliver Reward</Text>}
          </TouchableOpacity>
        </View>

        <Text style={[styles.sectionLabel, { marginTop: 18 }]}>ISSUED REWARDS ({rewards.length})</Text>
        {loading ? (
          <ActivityIndicator color="#007F73" style={{ marginTop: 20 }} />
        ) : rewards.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>No admin rewards issued yet.</Text>
          </View>
        ) : (
          rewards.map((rw) => (
            <View key={String(rw.id || rw._id)} style={styles.rewardCard}>
              <View style={styles.rewardTop}>
                <Text style={styles.rewardIcon}>{rw.icon || '🎁'}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rewardTitle}>{rw.title}</Text>
                  <Text style={styles.rewardTarget}>
                    {rw.targetType === 'user' && rw.targetUser
                      ? `For: ${rw.targetUser.name} (${rw.targetUser.email})`
                      : rw.targetType === 'college'
                        ? `College: ${rw.targetCollege}`
                        : 'Audience: All Students'}
                  </Text>
                </View>
                {rw.valueLabel ? (
                  <View style={styles.valuePill}>
                    <Text style={styles.valuePillText}>{rw.valueLabel}</Text>
                  </View>
                ) : null}
              </View>
              {rw.description ? <Text style={styles.rewardDesc}>{rw.description}</Text> : null}
              <View style={styles.rewardFooter}>
                <Text style={styles.footerMeta}>
                  Claimed: {rw.claimedCount || 0} {rw.promoCode ? `• Code: ${rw.promoCode}` : ''}
                </Text>
                <TouchableOpacity onPress={() => handleDelete(rw)}>
                  <Text style={styles.deleteTxt}>Delete</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))
        )}
      </ScrollView>

      <Modal visible={userPickerOpen} animationType="slide" transparent onRequestClose={() => setUserPickerOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select User Account</Text>
              <TouchableOpacity onPress={() => setUserPickerOpen(false)}>
                <Text style={{ color: '#00A896', fontWeight: '700', fontSize: 14 }}>Close</Text>
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.input}
              placeholder="Search by name, email, or college..."
              placeholderTextColor="#6e7681"
              value={userSearch}
              onChangeText={setUserSearch}
            />
            <FlatList
              data={filteredUsers}
              keyExtractor={(item) => String(item._id || item.id)}
              style={{ maxHeight: 380 }}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={styles.userRow}
                  onPress={() => {
                    setSelectedUser(item);
                    setUserPickerOpen(false);
                  }}
                >
                  <Text style={styles.userName}>{item.name}</Text>
                  <Text style={styles.userEmail}>{item.email} • {item.college || 'Campus'}</Text>
                </TouchableOpacity>
              )}
              ListEmptyComponent={<Text style={styles.emptyText}>No matching user accounts.</Text>}
            />
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#0B1623' },
  container: { flex: 1 },
  content: { padding: 16, paddingBottom: 48 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  backBtn: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 10, backgroundColor: '#102A43', borderWidth: 1, borderColor: '#223A54' },
  backTxt: { color: '#CBD5E1', fontWeight: '700', fontSize: 13 },
  badge: { color: '#007F73', fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  title: { color: '#ffffff', fontSize: 20, fontWeight: '900' },
  card: { backgroundColor: '#102A43', borderRadius: 14, borderWidth: 1, borderColor: '#223A54', padding: 14 },
  sectionLabel: { color: '#8b949e', fontSize: 10, fontWeight: '800', letterSpacing: 1, marginBottom: 8, marginTop: 6 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 },
  chip: { paddingVertical: 7, paddingHorizontal: 12, borderRadius: 999, backgroundColor: '#0B1623', borderWidth: 1, borderColor: '#223A54' },
  chipActive: { backgroundColor: '#007F73', borderColor: '#00A896' },
  chipText: { color: '#C5D4E4', fontSize: 12, fontWeight: '700' },
  chipTextActive: { color: '#ffffff' },
  pickerBtn: { backgroundColor: '#0B1623', borderRadius: 10, borderWidth: 1, borderColor: '#007F73', padding: 12, marginBottom: 10 },
  pickerText: { color: '#E2E8F0', fontSize: 13, fontWeight: '600' },
  input: { backgroundColor: '#0B1623', color: '#ffffff', borderRadius: 10, borderWidth: 1, borderColor: '#223A54', paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, marginBottom: 10 },
  twoCol: { flexDirection: 'row', gap: 8 },
  grantBtn: { backgroundColor: '#007F73', borderRadius: 12, paddingVertical: 13, alignItems: 'center', marginTop: 4 },
  grantBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  emptyBox: { backgroundColor: '#102A43', borderRadius: 12, padding: 20, alignItems: 'center', borderWidth: 1, borderColor: '#223A54' },
  emptyText: { color: '#8b949e', fontSize: 13, textAlign: 'center', padding: 12 },
  rewardCard: { backgroundColor: '#102A43', borderRadius: 12, borderWidth: 1, borderColor: '#223A54', padding: 13, marginBottom: 10 },
  rewardTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rewardIcon: { fontSize: 24 },
  rewardTitle: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  rewardTarget: { color: '#94a3b8', fontSize: 11, marginTop: 2 },
  valuePill: { backgroundColor: 'rgba(0,168,150,0.18)', borderWidth: 1, borderColor: '#00A896', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  valuePillText: { color: '#27C7B5', fontSize: 11, fontWeight: '800' },
  rewardDesc: { color: '#cbd5e1', fontSize: 12, marginTop: 8, lineHeight: 17 },
  rewardFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#223A54' },
  footerMeta: { color: '#8b949e', fontSize: 11, fontWeight: '600' },
  deleteTxt: { color: '#f87171', fontSize: 12, fontWeight: '700' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.72)', justifyContent: 'center', padding: 16 },
  modalBox: { backgroundColor: '#102A43', borderRadius: 16, borderWidth: 1, borderColor: '#223A54', padding: 16 },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  modalTitle: { color: '#ffffff', fontSize: 16, fontWeight: '800' },
  userRow: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#223A54' },
  userName: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  userEmail: { color: '#94a3b8', fontSize: 11, marginTop: 2 },
});

export default AdminRewardsScreen;
