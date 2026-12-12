import React, { useState, useEffect } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  ActivityIndicator, TextInput, Image, Modal, Alert as RNAlert,
  KeyboardAvoidingView, Platform, Linking, DeviceEventEmitter,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { Btn, Alert, Card } from '../components/UI';
import TopHeader from '../components/TopHeader';
import FloatingChatBot from '../components/FloatingChatBot';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { colors, spacing, radius } from '../theme';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { uploadMediaAssetWithRetry } from '../services/cloudinary';
import * as api from '../services/api';
import { openGoogleMaps } from '../utils/maps';
import { getDisplayUSN } from '../utils/usn';

// ════════════════════════════════════════════════════════════════
//  RATINGS SCREEN
// ════════════════════════════════════════════════════════════════

export function RatingModal({ visible, rideId, targetUser, targetRole = 'buddy', buddyLabel, onClose, onLater, onSkip, onSubmitted }) {
  const { isDark } = useTheme();
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (visible) {
      setRating(5);
      setComment('');
      setError('');
    }
  }, [visible, rideId, targetUser?._id, targetUser?.userId, targetUser]);

  if (!visible) return null;

  const handleLater = onLater || onClose;
  const handleSkip = onSkip || handleLater;

  const handleSubmit = async () => {
    if (rating < 1) {
      setError('Please select at least 1 star');
      return;
    }
    if (!rideId) {
      setError('Ride ID is missing for rating');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await api.submitRating({
        rideId,
        reviewee: targetUser?._id || targetUser?.userId || targetUser,
        rating,
        comment: comment.trim(),
      });
      if (onSubmitted) onSubmitted();
      else onClose();
    } catch (e) {
      const msg = e.message || 'Failed to submit rating';
      if (e.status === 409 || /already rated/i.test(msg)) {
        if (onSubmitted) onSubmitted();
        else onClose();
        return;
      }
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const targetDisplay = buddyLabel || (
    targetUser?.usn && targetUser.usn.toUpperCase() !== 'STUDENT'
      ? `USN ${targetUser.usn.slice(-3).toUpperCase()}`
      : (targetUser?.name || 'your buddy')
  );

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleLater}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
        <View style={{ width: '100%', maxWidth: 360, backgroundColor: isDark ? '#142536' : '#FFFFFF', borderRadius: radius.xl, borderWidth: 1, borderColor: isDark ? '#223A54' : '#e2e8f0', padding: 24, alignItems: 'center' }}>
          <Text style={{ fontSize: 36, marginBottom: 8 }}>⭐</Text>
          <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 18, fontWeight: '800', textAlign: 'center', marginBottom: 4 }}>
            Rate Your {targetRole === 'driver' ? 'Rider' : 'Buddy'}
          </Text>
          <Text style={{ color: isDark ? colors.text2 : '#64748b', fontSize: 13, textAlign: 'center', marginBottom: 14 }}>
            How was your campus commute with <Text style={{ color: colors.accent, fontWeight: '700' }}>{targetDisplay}</Text>?
          </Text>

          {/* Star selector — tap selected top star to remove it, or tap any star to set/add up to that position */}
          <View style={{ flexDirection: 'row', gap: 10, marginBottom: 6 }}>
            {[1, 2, 3, 4, 5].map(n => (
              <TouchableOpacity
                key={n}
                onPress={() => setRating(prev => (prev === n ? Math.max(0, n - 1) : n))}
                activeOpacity={0.7}
              >
                <Text style={{ fontSize: 36, color: n <= rating ? colors.accent : (isDark ? '#26344d' : '#cbd5e1') }}>
                  {n <= rating ? '★' : '☆'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={{ color: isDark ? colors.text3 : '#64748b', fontSize: 11, marginBottom: 12 }}>
            {rating > 0 ? `${rating}/5 stars (tap selected star again to remove)` : 'Tap stars to add your rating'}
          </Text>

          {error ? <Alert message={error} /> : null}

          <TextInput
            style={{
              width: '100%',
              backgroundColor: isDark ? '#1B3047' : '#f1f5f9',
              borderWidth: 1,
              borderColor: isDark ? '#26344d' : '#cbd5e1',
              borderRadius: radius.md,
              color: isDark ? '#F8FAFC' : '#102A43',
              paddingHorizontal: 14,
              paddingVertical: 10,
              fontSize: 13,
              height: 70,
              textAlignVertical: 'top',
              marginBottom: 16,
            }}
            value={comment}
            onChangeText={setComment}
            placeholder="Optional feedback (punctual, safe driving, etc.)"
            placeholderTextColor={isDark ? '#8b96b0' : '#94a3b8'}
            multiline
            maxLength={300}
          />

          <View style={{ width: '100%', gap: 10 }}>
            <Btn label={submitting ? 'Submitting…' : 'Submit ⭐'} onPress={handleSubmit} loading={submitting} />
            <View style={{ flexDirection: 'row', gap: 10, width: '100%' }}>
              <Btn label="Later" onPress={handleLater} variant="outline" style={{ flex: 1 }} />
              <TouchableOpacity
                onPress={handleSkip}
                activeOpacity={0.75}
                style={{
                  flex: 1,
                  paddingVertical: 11,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: isDark ? '#334155' : '#cbd5e1',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ color: isDark ? '#94a3b8' : '#64748b', fontSize: 13.5, fontWeight: '700' }}>Skip</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function StarRow({ value, onChange }) {
  return (
    <View style={{ flexDirection: 'row', gap: 6 }}>
      {[1, 2, 3, 4, 5].map(n => (
        <TouchableOpacity key={n} onPress={() => onChange?.(n)}>
          <Text style={{ fontSize: 28, color: n <= value ? colors.accent : colors.text3 }}>★</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

export function RatingsScreen({ navigation }) {
  const { isDark } = useTheme();
  const { user } = useAuth();
  const [ratings,     setRatings]     = useState([]);
  const [pastRides,   setPastRides]   = useState([]);
  const [loading,     setLoading]     = useState(true);
  const [showForm,    setShowForm]    = useState(false);
  const [form,        setForm]        = useState({ rating: 0, comment: '' });
  const [selectedRide,setSelectedRide]= useState(null);
  const [submitting,  setSubmitting]  = useState(false);
  const [error,       setError]       = useState('');
  const [success,     setSuccess]     = useState('');

  useEffect(() => {
    const userId = user?._id || user?.userId;
    Promise.all([
      api.getMyRatings().then(setRatings).catch(() => {}),
      api.getMyBookings().then(b => setPastRides(b.filter(bk => bk.status === 'accepted'))).catch(() => {}),
    ]).finally(() => setLoading(false));
  }, []);

  const submitRating = async () => {
    if (!selectedRide) { setError('Select a ride to rate'); return; }
    if (form.rating < 1) { setError('Please select a star rating'); return; }
    setError(''); setSubmitting(true);
    try {
      const r = await api.submitRating({
        rideId:   selectedRide.rideId?._id || selectedRide.rideId,
        reviewee: selectedRide.rideId?.providerId?._id || selectedRide.rideId?.providerId,
        rating:   form.rating,
        comment:  form.comment,
      });
      setRatings(prev => [r, ...prev]);
      setSuccess('Rating submitted! Thank you.');
      setShowForm(false);
      setForm({ rating: 0, comment: '' });
      setSelectedRide(null);
    } catch (e) {
      setError(e.message || 'Failed to submit rating');
    } finally {
      setSubmitting(false);
    }
  };

  const avg = ratings.length > 0
    ? (ratings.reduce((s, r) => s + (r.rating || 0), 0) / ratings.length).toFixed(1)
    : '—';

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: isDark ? colors.bg : '#F4F7FA' }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <TouchableOpacity onPress={() => navigation.goBack()} style={{ marginBottom: 16 }}>
          <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 14 }}>← Back</Text>
        </TouchableOpacity>
        <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 22, fontWeight: '800', marginBottom: spacing.md }}>⭐ Ratings</Text>

        {/* Summary or Lock Card */}
        {ratings.length < 10 ? (
          <View style={[styles.summaryCard, { backgroundColor: isDark ? colors.surface : '#ffffff', borderColor: isDark ? colors.border : '#cbd5e1' }]}>
            <Text style={{ fontSize: 32, marginBottom: 6 }}>🔒</Text>
            <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 18, fontWeight: '800', textAlign: 'center', marginBottom: 4 }}>
              Rating Locked ({ratings.length}/10 Rides)
            </Text>
            <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 13, textAlign: 'center', lineHeight: 18, maxWidth: 280 }}>
              Ratings unlock after completing 10 rides to ensure reliable averages and protect student privacy.
            </Text>
            <View style={{ width: '80%', height: 6, backgroundColor: colors.surface2, borderRadius: 3, marginVertical: 12, overflow: 'hidden' }}>
              <View style={{ width: `${Math.min(100, (ratings.length / 10) * 100)}%`, height: '100%', backgroundColor: colors.accent }} />
            </View>
            <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '700' }}>
              {10 - ratings.length} more ride{10 - ratings.length !== 1 ? 's' : ''} to unlock
            </Text>
          </View>
        ) : (
          <View style={[styles.summaryCard, { backgroundColor: isDark ? colors.surface : '#ffffff', borderColor: isDark ? colors.border : '#cbd5e1' }]}>
            <Text style={styles.bigNum}>{avg}</Text>
            <StarRow value={Math.round(parseFloat(avg) || 0)} />
            <Text style={{ color: colors.text2, fontSize: 12, marginTop: 8 }}>{ratings.length} verified ride{ratings.length !== 1 ? 's' : ''}</Text>
            <Text style={{ color: colors.text3, fontSize: 11, marginTop: 8, textAlign: 'center' }}>
              🔒 Reviewer identities and individual comments remain private to protect campus commuters.
            </Text>
          </View>
        )}

        <Alert message={error} />
        <Alert message={success} type="success" />

        {/* Rate a ride */}
        {pastRides.length > 0 && (
          <TouchableOpacity style={styles.addRatingBtn} onPress={() => setShowForm(s => !s)}>
            <Text style={styles.addRatingBtnText}>{showForm ? '✕ Cancel' : '+ Rate a Ride'}</Text>
          </TouchableOpacity>
        )}

        {showForm && (
          <View style={[styles.formCard, { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', borderColor: isDark ? colors.border : '#cbd5e1' }]}>
            <Text style={{ color: colors.text2, fontSize: 12, fontWeight: '600', marginBottom: 8 }}>SELECT RIDE</Text>
            {pastRides.map(bk => {
              const r = bk.rideId;
              const isSelected = selectedRide?._id === bk._id;
              return (
                <TouchableOpacity
                  key={bk._id}
                  onPress={() => setSelectedRide(bk)}
                  style={[styles.rideChip, isSelected && styles.rideChipActive]}
                >
                  <Text style={{ color: isSelected ? colors.accent : colors.text2, fontSize: 12 }} numberOfLines={1}>
                    {r?.pickup?.address?.split(',')[0] || '?'} → {r?.drop?.address?.split(',')[0] || '?'} ·{' '}
                    {r?.date ? new Date(r.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''}
                  </Text>
                </TouchableOpacity>
              );
            })}
            <Text style={{ color: colors.text2, fontSize: 12, fontWeight: '600', marginTop: 14, marginBottom: 8 }}>YOUR RATING</Text>
            <StarRow value={form.rating} onChange={n => setForm(f => ({ ...f, rating: n }))} />
            <Btn label="Submit Rating" onPress={submitRating} loading={submitting} style={{ marginTop: 14 }} />
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

// ════════════════════════════════════════════════════════════════
//  ADMIN DASHBOARD SCREEN
// ════════════════════════════════════════════════════════════════
export function AdminDashboardScreen({ navigation }) {
  const [stats,        setStats]        = useState(null);
  const [users,        setUsers]        = useState([]);
  const [kycList,      setKycList]      = useState([]);
  const [ridesList,    setRidesList]    = useState([]);
  const [rideFilter,   setRideFilter]   = useState('all'); // 'all' | 'active' | 'completed' | 'cancelled'
  const [kycSubTab,    setKycSubTab]    = useState('pending'); // 'pending' | 'approved' | 'all'
  const [expandedUserDocs, setExpandedUserDocs] = useState({});
  const [tab,          setTab]          = useState('kyc');
  const [loading,      setLoading]      = useState(true);
  const [acting,       setActing]       = useState({});
  const [search,       setSearch]       = useState('');
  const [roleFilter,   setRoleFilter]   = useState('all');
  const [previewDoc,   setPreviewDoc]   = useState(null);
  const [selectedUserDetail, setSelectedUserDetail] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');

  const loadData = () => {
    setLoading(true);
    setErrorMessage('');

    Promise.allSettled([
      api.getAdminStats(),
      api.getAllUsers(),
      api.getKycRequests('all'),
      api.getAdminRides(),
    ]).then(([sRes, uRes, kRes, rRes]) => {
      let loadedUsers = [];
      let loadedKyc = [];
      let loadedRides = [];

      if (uRes.status === 'fulfilled' && Array.isArray(uRes.value)) {
        loadedUsers = uRes.value;
        setUsers(loadedUsers);
      } else if (uRes.status === 'rejected') {
        setErrorMessage(uRes.reason?.message || 'Admin authentication required');
      }

      if (kRes.status === 'fulfilled' && Array.isArray(kRes.value)) {
        loadedKyc = kRes.value;
        setKycList(loadedKyc);
      }

      if (rRes.status === 'fulfilled') {
        loadedRides = Array.isArray(rRes.value) ? rRes.value : (rRes.value?.rides || []);
        setRidesList(loadedRides);
      }

      if (sRes.status === 'fulfilled' && sRes.value) {
        setStats(sRes.value);
      } else {
        // Fallback stats computed from live data
        setStats({
          totalUsers: loadedUsers.length,
          totalProviders: loadedUsers.filter(u => u.role === 'provider' || u.role === 'both').length,
          totalSeekers: loadedUsers.filter(u => u.role === 'seeker' || u.role === 'both').length,
          verifiedUsers: loadedUsers.filter(u => u.kycStatus === 'approved').length,
          pendingKYC: loadedKyc.filter(k => k.kycStatus === 'pending').length,
          totalRides: loadedRides.length,
          activeRides: loadedRides.filter(r => r.status === 'active' || r.status === 'in-progress').length,
        });
      }
    }).finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, []);

  const act = async (id, action, reason) => {
    setActing(a => ({ ...a, [id]: true }));
    try {
      if (action === 'block') {
        await api.blockUser(id, reason);
        setUsers(u => u.map(x => x._id === id ? { ...x, isBlocked: true, blocked: true } : x));
        RNAlert.alert('User Blocked', 'Account has been blocked.');
      }
      if (action === 'unblock') {
        await api.unblockUser(id);
        setUsers(u => u.map(x => x._id === id ? { ...x, isBlocked: false, blocked: false } : x));
        RNAlert.alert('User Unblocked', 'Account has been unblocked.');
      }
      if (action === 'approveKyc') {
        await api.approveKyc(id);
        setKycList(k => k.map(x => (x._id || x.id) === id ? { ...x, kycStatus: 'approved' } : x));
        setUsers(u => u.map(x => (x._id || x.id) === id ? { ...x, kycStatus: 'approved' } : x));
        RNAlert.alert('✅ KYC Approved', 'Student documents and vehicle details verified and approved successfully!');
      }
      if (action === 'rejectKyc') {
        await api.rejectKyc(id, reason || 'Documents unclear or invalid');
        setKycList(k => k.map(x => (x._id || x.id) === id ? { ...x, kycStatus: 'rejected' } : x));
        setUsers(u => u.map(x => (x._id || x.id) === id ? { ...x, kycStatus: 'rejected' } : x));
        RNAlert.alert('❌ KYC Rejected', 'Student KYC has been rejected.');
      }
      if (action === 'deleteRide') {
        await api.deleteAdminRide(id);
        setRidesList(r => r.filter(x => x._id !== id));
        RNAlert.alert('Ride Removed', 'The ride has been removed and pending bookings cancelled.');
      }
    } catch (e) {
      RNAlert.alert('Error', e.message || 'Action failed');
    } finally {
      setActing(a => ({ ...a, [id]: false }));
    }
  };

  const pendingKycList = kycList.filter(k => 
    k.kycStatus === 'pending' || 
    k.kycDocuments?.vehicleStatus === 'pending' || 
    (k.vehicles || []).some(v => v.status === 'pending')
  );
  const approvedKycList = kycList.filter(k => 
    k.kycStatus === 'approved' || 
    k.kycDocuments?.vehicleStatus === 'approved' || 
    (k.vehicles || []).some(v => v.status === 'approved')
  );
  const displayedKycList = kycSubTab === 'pending' ? pendingKycList : kycSubTab === 'approved' ? approvedKycList : kycList;

  const filteredUsers = users.filter(u => {
    const matchesSearch = !search ||
      u.name?.toLowerCase().includes(search.toLowerCase()) ||
      u.email?.toLowerCase().includes(search.toLowerCase()) ||
      u.college?.toLowerCase().includes(search.toLowerCase()) ||
      u.usn?.toLowerCase().includes(search.toLowerCase()) ||
      u.phone?.includes(search);

    if (!matchesSearch) return false;
    if (roleFilter === 'providers') return u.role === 'provider' || u.role === 'both';
    if (roleFilter === 'seekers') return u.role === 'seeker' || u.role === 'both';
    if (roleFilter === 'blocked') return u.blocked || u.isBlocked;
    return true;
  });

  const filteredRides = ridesList.filter(r => {
    if (rideFilter === 'active') return r.status === 'active' || r.status === 'in-progress';
    if (rideFilter === 'completed') return r.status === 'completed';
    if (rideFilter === 'cancelled') return r.status === 'cancelled';
    return true;
  });

  const TABS = [
    { key: 'kyc',       label: `🪪 Verifications (${pendingKycList.length})` },
    { key: 'users',     label: `👥 Users (${users.length})` },
    { key: 'rides',     label: `🚗 Rides (${ridesList.length})` },
    { key: 'overview',  label: '📊 Analytics' },
  ];

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {/* Header */}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.md }}>
          <View>
            <Text style={{ color: colors.accent, fontSize: 22, fontWeight: '800' }}>🛡️ Admin Portal</Text>
            <Text style={{ color: colors.text3, fontSize: 12, marginTop: 2 }}>Hogo Document Verification & Governance</Text>
          </View>
          <TouchableOpacity onPress={loadData} style={{ paddingHorizontal: 12, paddingVertical: 6, backgroundColor: colors.surface2, borderRadius: radius.full, borderWidth: 1, borderColor: colors.border }}>
            <Text style={{ color: colors.text2, fontSize: 12, fontWeight: '700' }}>↻ Refresh</Text>
          </TouchableOpacity>
        </View>

        {errorMessage ? (
          <View style={{ backgroundColor: 'rgba(255,82,82,0.12)', borderWidth: 1, borderColor: colors.red, borderRadius: radius.md, padding: 12, marginBottom: 12 }}>
            <Text style={{ color: colors.red, fontSize: 13, fontWeight: '700' }}>⚠️ Notice</Text>
            <Text style={{ color: colors.text2, fontSize: 12, marginTop: 4 }}>{errorMessage}</Text>
          </View>
        ) : null}

        {/* Tab bar */}
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: spacing.md }}>
          {TABS.map(t => (
            <TouchableOpacity
              key={t.key}
              onPress={() => setTab(t.key)}
              style={[styles.tabChip, tab === t.key && styles.tabChipActive, { flex: 1, alignItems: 'center' }]}
            >
              <Text style={[styles.tabChipText, tab === t.key && styles.tabChipTextActive]}>{t.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {loading ? (
          <ActivityIndicator color={colors.accent} style={{ marginTop: 40 }} />
        ) : (
          <>
            {/* ── KYC & VEHICLE VERIFICATIONS TAB ── */}
            {tab === 'kyc' && (
              <>
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
                  <TouchableOpacity
                    onPress={() => setKycSubTab('pending')}
                    style={[styles.roleFilterChip, kycSubTab === 'pending' && styles.roleFilterChipActive]}
                  >
                    <Text style={[styles.roleFilterChipText, kycSubTab === 'pending' && styles.roleFilterChipTextActive]}>
                      ⏳ Pending ({pendingKycList.length})
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setKycSubTab('approved')}
                    style={[styles.roleFilterChip, kycSubTab === 'approved' && styles.roleFilterChipActive]}
                  >
                    <Text style={[styles.roleFilterChipText, kycSubTab === 'approved' && styles.roleFilterChipTextActive]}>
                      ✅ Approved ({approvedKycList.length})
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setKycSubTab('all')}
                    style={[styles.roleFilterChip, kycSubTab === 'all' && styles.roleFilterChipActive]}
                  >
                    <Text style={[styles.roleFilterChipText, kycSubTab === 'all' && styles.roleFilterChipTextActive]}>
                      All ({kycList.length})
                    </Text>
                  </TouchableOpacity>
                </View>

                {displayedKycList.length === 0 ? (
                  <View style={{ padding: 40, alignItems: 'center', backgroundColor: colors.surface, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.border }}>
                    <Text style={{ fontSize: 40, marginBottom: 12 }}>{kycSubTab === 'approved' ? '📂' : '✅'}</Text>
                    <Text style={{ color: colors.text, fontSize: 16, fontWeight: '700', marginBottom: 4 }}>
                      {kycSubTab === 'approved' ? 'No Approved Requests Yet' : 'All Caught Up'}
                    </Text>
                    <Text style={{ color: colors.text3, fontSize: 13, textAlign: 'center' }}>
                      {kycSubTab === 'approved' ? 'Approved user verifications will appear here.' : 'No pending student KYC or vehicle registration requests awaiting review.'}
                    </Text>
                  </View>
                ) : (
                  displayedKycList.map(k => {
                    const id = k._id || k.id;
                    const name = k.name || k.userId?.name || 'Student Commuter';
                    const email = k.email || k.userId?.email || '—';
                    const college = k.college || k.userId?.college || 'Campus Commuter';
                    const phone = k.phone || k.userId?.phone || '—';
                    const role = k.role || k.userId?.role || 'provider';
                    const usn = k.usn || k.userId?.usn || '';
                    const docs = k.kycDocuments || k.documents || {};
                    const isApproved = k.kycStatus === 'approved';
                    const vehicleNum = docs.vehicleNumber || k.vehicles?.[0]?.vehicleNumber;
                    const vehicleName = docs.vehicleName || k.vehicles?.[0]?.vehicleName;
                    const vehicleType = docs.vehicleType || k.vehicles?.[0]?.vehicleType || 'car';

                    const typeEmoji = vehicleType.toLowerCase() === 'bike' ? '🏍️' : vehicleType.toLowerCase() === 'suv' ? '🚙' : vehicleType.toLowerCase() === 'xuv' ? '🏎️' : '🚗';

                    return (
                      <View key={id} style={styles.kycCardNew}>
                        {/* Header info */}
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: colors.text, fontSize: 16, fontWeight: '800' }}>{name}</Text>
                            <Text style={{ color: colors.text2, fontSize: 12, marginTop: 2 }}>{email} • {phone}</Text>
                            <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '700', marginTop: 2 }}>🏫 {college}</Text>
                            {usn ? <Text style={{ color: colors.text3, fontSize: 11, marginTop: 1 }}>USN: {usn}</Text> : null}
                          </View>
                          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                            <View style={{ backgroundColor: isApproved ? 'rgba(0,230,118,0.15)' : colors.accentDim, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.full, borderWidth: 1, borderColor: isApproved ? colors.green : colors.accent }}>
                              <Text style={{ color: isApproved ? colors.green : colors.accent, fontSize: 10, fontWeight: '800' }}>
                                {isApproved ? '✓ VERIFIED' : role.toUpperCase()}
                              </Text>
                            </View>
                          </View>
                        </View>

                        {/* Vehicle Details */}
                        {vehicleNum && (
                          <View style={{ backgroundColor: '#090d14', borderRadius: radius.md, padding: 10, borderWidth: 1, borderColor: 'rgba(255,160,0,0.3)', marginBottom: 10 }}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '800' }}>
                                {typeEmoji} {vehicleName || 'Registered Vehicle'}
                              </Text>
                              <View style={{ backgroundColor: 'rgba(255,160,0,0.2)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                                <Text style={{ color: colors.accent, fontSize: 10, fontWeight: '800' }}>{vehicleType.toUpperCase()}</Text>
                              </View>
                            </View>
                            <Text style={{ color: '#fff', fontSize: 14, fontWeight: '900', letterSpacing: 1 }}>
                              {vehicleNum}
                            </Text>
                          </View>
                        )}

                        {/* Document inspection list */}
                        <View style={{ gap: 8, marginBottom: 14 }}>
                          {docs.aadhar ? (
                            <TouchableOpacity
                              onPress={() => setPreviewDoc({ title: `Aadhar Card — ${name}`, url: docs.aadhar })}
                              style={styles.docInspectBtn}
                              activeOpacity={0.8}
                            >
                              <Text style={{ fontSize: 15 }}>🪪</Text>
                              <Text style={styles.docInspectText}>Aadhar Card</Text>
                              <Text style={styles.docInspectAction}>Tap to view ↗</Text>
                            </TouchableOpacity>
                          ) : (
                            <View style={[styles.docInspectBtn, { opacity: 0.5 }]}>
                              <Text style={{ fontSize: 15 }}>🪪</Text>
                              <Text style={styles.docInspectText}>Aadhar: Not uploaded</Text>
                            </View>
                          )}

                          {docs.collegeIdCard ? (
                            <TouchableOpacity
                              onPress={() => setPreviewDoc({ title: `College ID Card — ${name}`, url: docs.collegeIdCard })}
                              style={styles.docInspectBtn}
                              activeOpacity={0.8}
                            >
                              <Text style={{ fontSize: 15 }}>🎓</Text>
                              <Text style={styles.docInspectText}>College ID Card</Text>
                              <Text style={styles.docInspectAction}>Tap to view ↗</Text>
                            </TouchableOpacity>
                          ) : (
                            <View style={[styles.docInspectBtn, { opacity: 0.5 }]}>
                              <Text style={{ fontSize: 15 }}>🎓</Text>
                              <Text style={styles.docInspectText}>College ID: Not uploaded</Text>
                            </View>
                          )}

                          {docs.drivingLicense ? (
                            <TouchableOpacity
                              onPress={() => setPreviewDoc({ title: `Driving License — ${name}`, url: docs.drivingLicense })}
                              style={styles.docInspectBtn}
                              activeOpacity={0.8}
                            >
                              <Text style={{ fontSize: 15 }}>🚘</Text>
                              <Text style={styles.docInspectText}>Driving License</Text>
                              <Text style={styles.docInspectAction}>Tap to view ↗</Text>
                            </TouchableOpacity>
                          ) : null}
                        </View>

                        {/* Action Decision Buttons */}
                        {isApproved ? (
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: 'rgba(0,230,118,0.08)', borderRadius: radius.md, padding: 10, borderWidth: 1, borderColor: colors.green + '44' }}>
                            <Text style={{ color: colors.green, fontSize: 12, fontWeight: '700' }}>✓ Verified & Approved</Text>
                            <TouchableOpacity
                              disabled={acting[id]}
                              onPress={() => {
                                RNAlert.alert(
                                  'Revoke Verification',
                                  `Are you sure you want to revoke approval for ${name}?`,
                                  [
                                    { text: 'Cancel', style: 'cancel' },
                                    { text: 'Revoke', style: 'destructive', onPress: () => act(id, 'rejectKyc', 'Verification revoked by admin') },
                                  ]
                                );
                              }}
                              style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.sm, backgroundColor: 'rgba(255,82,82,0.15)', borderWidth: 1, borderColor: colors.red }}
                            >
                              <Text style={{ color: colors.red, fontSize: 11, fontWeight: '700' }}>Revoke Approval</Text>
                            </TouchableOpacity>
                          </View>
                        ) : (
                          <View style={{ flexDirection: 'row', gap: 10 }}>
                            <TouchableOpacity
                              disabled={acting[id]}
                              onPress={() => {
                                RNAlert.alert(
                                  '✓ Approve Verification',
                                  `Approve KYC documents and vehicle for ${name}?`,
                                  [
                                    { text: 'Cancel', style: 'cancel' },
                                    { text: 'Approve', onPress: () => act(id, 'approveKyc') },
                                  ]
                                );
                              }}
                              style={[styles.kycActionBtn, { backgroundColor: 'rgba(0,230,118,0.15)', borderColor: colors.green }]}
                              activeOpacity={0.8}
                            >
                              <Text style={{ color: colors.green, fontWeight: '800', fontSize: 13, textAlign: 'center' }}>
                                {acting[id] ? '…' : '✓ Approve'}
                              </Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                              disabled={acting[id]}
                              onPress={() => {
                                RNAlert.alert(
                                  '✕ Reject KYC',
                                  `Reject KYC submission for ${name}?`,
                                  [
                                    { text: 'Cancel', style: 'cancel' },
                                    { text: 'Reject', style: 'destructive', onPress: () => act(id, 'rejectKyc', 'Documents unclear or invalid') },
                                  ]
                                );
                              }}
                              style={[styles.kycActionBtn, { backgroundColor: 'rgba(255,82,82,0.15)', borderColor: colors.red }]}
                              activeOpacity={0.8}
                            >
                              <Text style={{ color: colors.red, fontWeight: '800', fontSize: 13, textAlign: 'center' }}>
                                {acting[id] ? '…' : '✕ Reject'}
                              </Text>
                            </TouchableOpacity>
                          </View>
                        )}
                      </View>
                    );
                  })
                )}
              </>
            )}

            {/* ── MANAGE USERS TAB ── */}
            {tab === 'users' && (
              <>
                <TextInput
                  style={styles.input}
                  value={search}
                  onChangeText={setSearch}
                  placeholder="Search by name, email, college, USN…"
                  placeholderTextColor={colors.text3}
                />

                {/* Filter chips */}
                <View style={{ flexDirection: 'row', gap: 6, marginBottom: 12 }}>
                  {[
                    { key: 'all', label: `All (${users.length})` },
                    { key: 'providers', label: 'Providers' },
                    { key: 'seekers', label: 'Seekers' },
                    { key: 'blocked', label: 'Blocked' },
                  ].map(f => (
                    <TouchableOpacity
                      key={f.key}
                      onPress={() => setRoleFilter(f.key)}
                      style={[styles.roleFilterChip, roleFilter === f.key && styles.roleFilterChipActive]}
                    >
                      <Text style={[styles.roleFilterChipText, roleFilter === f.key && styles.roleFilterChipTextActive]}>{f.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {filteredUsers.length === 0 ? (
                  <View style={{ padding: 30, alignItems: 'center' }}>
                    <Text style={{ color: colors.text3, fontSize: 13 }}>No users matched the criteria.</Text>
                  </View>
                ) : (
                  filteredUsers.map(u => {
                    const hasDocs = !!(u.kycDocuments?.aadhar || u.kycDocuments?.collegeIdCard || u.kycDocuments?.drivingLicense || u.kycDocuments?.vehicleNumber || (u.vehicles && u.vehicles.length > 0));
                    const isExpanded = !!expandedUserDocs[u._id];

                    return (
                      <TouchableOpacity
                        key={u._id}
                        onPress={() => setSelectedUserDetail(u)}
                        activeOpacity={0.85}
                        style={[styles.userCard, { flexDirection: 'column', alignItems: 'stretch' }]}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                          <View style={{ flex: 1 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Text style={{ color: colors.text, fontSize: 14, fontWeight: '700' }}>{u.name}</Text>
                              <View style={{
                                backgroundColor: u.kycStatus === 'approved' ? 'rgba(0,230,118,0.15)' : 'rgba(255,160,0,0.15)',
                                paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4
                              }}>
                                <Text style={{ color: u.kycStatus === 'approved' ? colors.green : colors.accent, fontSize: 10, fontWeight: '800' }}>
                                  {u.kycStatus === 'approved' ? '✓ Verified' : 'KYC: ' + (u.kycStatus || 'none')}
                                </Text>
                              </View>
                            </View>
                            <Text style={{ color: colors.text2, fontSize: 11, marginTop: 2 }}>{u.email} • {u.phone || 'No phone'}</Text>
                            <Text style={{ color: colors.text3, fontSize: 11 }}>{u.college || 'Campus Commuter'} · {u.role?.toUpperCase()}</Text>
                            {u.usn ? <Text style={{ color: colors.text3, fontSize: 11 }}>USN: {u.usn}</Text> : null}
                            <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '700', marginTop: 4 }}>Tap to view full user details →</Text>
                          </View>

                          <TouchableOpacity
                            onPress={(e) => {
                              e?.stopPropagation?.();
                              const isBlk = u.isBlocked || u.blocked;
                              RNAlert.alert(
                                isBlk ? 'Unblock User' : 'Block User',
                                `Are you sure you want to ${isBlk ? 'unblock' : 'block'} ${u.name}?`,
                                [
                                  { text: 'Cancel', style: 'cancel' },
                                  { text: isBlk ? 'Unblock' : 'Block', style: isBlk ? 'default' : 'destructive', onPress: () => act(u._id, isBlk ? 'unblock' : 'block', 'Admin action') },
                                ]
                              );
                            }}
                            disabled={acting[u._id]}
                            style={[styles.userActionBtn, { borderColor: (u.isBlocked || u.blocked) ? colors.green : colors.red }]}
                          >
                            <Text style={{ color: (u.isBlocked || u.blocked) ? colors.green : colors.red, fontSize: 11, fontWeight: '700' }}>
                              {acting[u._id] ? '…' : (u.isBlocked || u.blocked) ? 'Unblock' : 'Block'}
                            </Text>
                          </TouchableOpacity>
                        </View>

                        {/* View Documents Toggle Button */}
                        <TouchableOpacity
                          onPress={() => setExpandedUserDocs(prev => ({ ...prev, [u._id]: !prev[u._id] }))}
                          style={{
                            marginTop: 10,
                            paddingVertical: 8,
                            paddingHorizontal: 12,
                            backgroundColor: isExpanded ? colors.accentDim : colors.surface2,
                            borderRadius: radius.md,
                            borderWidth: 1,
                            borderColor: isExpanded ? colors.accent : colors.border,
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                          activeOpacity={0.8}
                        >
                          <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '700' }}>
                            🪪 {isExpanded ? 'Hide Uploaded Documents ▲' : 'View Uploaded Documents ▼'}
                          </Text>
                          <Text style={{ color: colors.text3, fontSize: 11 }}>
                            {hasDocs ? 'Docs uploaded' : 'No docs'}
                          </Text>
                        </TouchableOpacity>

                        {/* Expanded documents view */}
                        {isExpanded && (
                          <View style={{ marginTop: 10, padding: 10, backgroundColor: '#0a0f18', borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, gap: 8 }}>
                            {u.kycDocuments?.aadhar ? (
                              <TouchableOpacity
                                onPress={() => setPreviewDoc({ title: `Aadhar Card — ${u.name}`, url: u.kycDocuments.aadhar })}
                                style={styles.docInspectBtn}
                                activeOpacity={0.8}
                              >
                                <Text style={{ fontSize: 15 }}>🪪</Text>
                                <Text style={styles.docInspectText}>Aadhar Card</Text>
                                <Text style={styles.docInspectAction}>Tap to view ↗</Text>
                              </TouchableOpacity>
                            ) : (
                              <View style={[styles.docInspectBtn, { opacity: 0.5 }]}>
                                <Text style={{ fontSize: 15 }}>🪪</Text>
                                <Text style={styles.docInspectText}>Aadhar: Not uploaded</Text>
                              </View>
                            )}

                            {u.kycDocuments?.collegeIdCard ? (
                              <TouchableOpacity
                                onPress={() => setPreviewDoc({ title: `College ID Card — ${u.name}`, url: u.kycDocuments.collegeIdCard })}
                                style={styles.docInspectBtn}
                                activeOpacity={0.8}
                              >
                                <Text style={{ fontSize: 15 }}>🎓</Text>
                                <Text style={styles.docInspectText}>College ID Card</Text>
                                <Text style={styles.docInspectAction}>Tap to view ↗</Text>
                              </TouchableOpacity>
                            ) : (
                              <View style={[styles.docInspectBtn, { opacity: 0.5 }]}>
                                <Text style={{ fontSize: 15 }}>🎓</Text>
                                <Text style={styles.docInspectText}>College ID: Not uploaded</Text>
                              </View>
                            )}

                            {u.kycDocuments?.drivingLicense ? (
                              <TouchableOpacity
                                onPress={() => setPreviewDoc({ title: `Driving License — ${u.name}`, url: u.kycDocuments.drivingLicense })}
                                style={styles.docInspectBtn}
                                activeOpacity={0.8}
                              >
                                <Text style={{ fontSize: 15 }}>🚘</Text>
                                <Text style={styles.docInspectText}>Driving License</Text>
                                <Text style={styles.docInspectAction}>Tap to view ↗</Text>
                              </TouchableOpacity>
                            ) : null}

                            {(u.kycDocuments?.vehicleNumber || (u.vehicles && u.vehicles.length > 0)) && (
                              <View style={{ backgroundColor: '#131b26', padding: 8, borderRadius: radius.sm, marginTop: 4 }}>
                                <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '800', marginBottom: 4 }}>🚗 REGISTERED VEHICLE(S)</Text>
                                {(u.vehicles && u.vehicles.length > 0 ? u.vehicles : [{
                                  vehicleNumber: u.kycDocuments?.vehicleNumber,
                                  vehicleName: u.kycDocuments?.vehicleName,
                                  vehicleType: u.kycDocuments?.vehicleType,
                                  status: u.kycDocuments?.vehicleStatus || 'pending'
                                }]).map((veh, vi) => (
                                  <Text key={vi} style={{ color: colors.text2, fontSize: 12, marginBottom: 2 }}>
                                    • {veh.vehicleNumber} ({veh.vehicleName || 'Vehicle'}) [{veh.vehicleType || 'car'}] — <Text style={{ color: veh.status === 'approved' ? colors.green : colors.accent }}>{veh.status?.toUpperCase()}</Text>
                                  </Text>
                                ))}
                              </View>
                            )}
                          </View>
                        )}
                      </TouchableOpacity>
                    );
                  })
                )}
              </>
            )}

            {/* ── LIVE RIDES TAB ── */}
            {tab === 'rides' && (
              <>
                {/* Status Filter chips */}
                <View style={{ flexDirection: 'row', gap: 6, marginBottom: 12 }}>
                  {[
                    { key: 'all',       label: `All (${ridesList.length})` },
                    { key: 'active',    label: '⚡ Active / Live' },
                    { key: 'completed', label: '✓ Completed' },
                    { key: 'cancelled', label: '✕ Cancelled' },
                  ].map(f => (
                    <TouchableOpacity
                      key={f.key}
                      onPress={() => setRideFilter(f.key)}
                      style={[styles.roleFilterChip, rideFilter === f.key && styles.roleFilterChipActive]}
                    >
                      <Text style={[styles.roleFilterChipText, rideFilter === f.key && styles.roleFilterChipTextActive]}>{f.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {filteredRides.length === 0 ? (
                  <View style={{ padding: 40, alignItems: 'center', backgroundColor: colors.surface, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.border }}>
                    <Text style={{ fontSize: 40, marginBottom: 12 }}>🚗</Text>
                    <Text style={{ color: colors.text, fontSize: 16, fontWeight: '700', marginBottom: 4 }}>No Rides Found</Text>
                    <Text style={{ color: colors.text3, fontSize: 13, textAlign: 'center' }}>No rides matching this status are currently listed.</Text>
                  </View>
                ) : (
                  filteredRides.map(r => {
                    const providerName = r.providerId?.name || r.providerName || 'Student Driver';
                    const providerCollege = r.providerId?.college || r.college || 'Campus';
                    const pickAddr = r.pickup?.address || 'Pickup Point';
                    const dropAddr = r.drop?.address || 'Drop Point';
                    const rDate = r.date ? new Date(r.date).toLocaleDateString('en-IN') : 'Today';
                    const rTime = r.time || '—';
                    const isActive = r.status === 'active' || r.status === 'in-progress';
                    const isCompleted = r.status === 'completed';

                    return (
                      <View key={r._id} style={styles.kycCardNew}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: colors.text, fontSize: 15, fontWeight: '800' }}>{providerName}</Text>
                            <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '700', marginTop: 1 }}>🏫 {providerCollege}</Text>
                          </View>
                          <View style={{
                            backgroundColor: isActive ? 'rgba(0,230,118,0.15)' : isCompleted ? 'rgba(33,150,243,0.15)' : 'rgba(255,82,82,0.15)',
                            paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.full, borderWidth: 1,
                            borderColor: isActive ? colors.green : isCompleted ? colors.blue : colors.red
                          }}>
                            <Text style={{ color: isActive ? colors.green : isCompleted ? colors.blue : colors.red, fontSize: 10, fontWeight: '800' }}>
                              {r.status?.toUpperCase()}
                            </Text>
                          </View>
                        </View>

                        {/* Vehicle & Pricing info */}
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#090d14', padding: 8, borderRadius: radius.md, marginBottom: 8 }}>
                          <Text style={{ color: colors.text2, fontSize: 12 }}>
                            🚘 {r.vehicleName || r.vehicleType || 'Vehicle'} • {r.vehicleNumber ? r.vehicleNumber : 'Plate hidden'}
                          </Text>
                          <Text style={{ color: colors.accent, fontSize: 13, fontWeight: '800' }}>
                            ₹{r.costPerSeat} / seat
                          </Text>
                        </View>

                        {/* Route display */}
                        <View style={{ gap: 4, marginBottom: 8 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={{ fontSize: 13, color: colors.green, fontWeight: '800' }}>📍</Text>
                            <Text style={{ color: colors.text, fontSize: 12, flex: 1 }} numberOfLines={1}>{pickAddr}</Text>
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={{ fontSize: 13, color: colors.red, fontWeight: '800' }}>🏁</Text>
                            <Text style={{ color: colors.text, fontSize: 12, flex: 1 }} numberOfLines={1}>{dropAddr}</Text>
                          </View>
                        </View>

                        {/* Schedule & seats */}
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6, borderTopWidth: 1, borderColor: colors.border }}>
                          <Text style={{ color: colors.text3, fontSize: 11 }}>
                            📅 {rDate} at {rTime} • 🪑 {isCompleted ? `${r.bookedSeats || 1} seat(s) booked` : `${r.seatsAvailable} seat(s) left`}
                          </Text>
                          {isActive && (
                            <TouchableOpacity
                              disabled={acting[r._id]}
                              onPress={() => {
                                RNAlert.alert(
                                  'Cancel Ride',
                                  `Are you sure you want to cancel and remove this ride from ${providerName}?`,
                                  [
                                    { text: 'Back', style: 'cancel' },
                                    { text: 'Cancel Ride', style: 'destructive', onPress: () => act(r._id, 'deleteRide') },
                                  ]
                                );
                              }}
                              style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: radius.sm, backgroundColor: 'rgba(255,82,82,0.12)', borderWidth: 1, borderColor: colors.red }}
                            >
                              <Text style={{ color: colors.red, fontSize: 11, fontWeight: '700' }}>
                                {acting[r._id] ? '…' : 'Cancel Ride'}
                              </Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      </View>
                    );
                  })
                )}
              </>
            )}

            {/* ── SYSTEM OVERVIEW & ANALYTICS TAB ── */}
            {tab === 'overview' && (
              <>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
                  {[
                    { label: 'Total Commuters',   value: stats?.totalUsers    || users.length, color: colors.accent, icon: '👥' },
                    { label: 'Active Live Rides', value: stats?.activeRides   || ridesList.filter(r => r.status === 'active').length, color: colors.green, icon: '🟢' },
                    { label: 'Pending KYC Review',value: pendingKycList.length, color: colors.red, icon: '⏳' },
                    { label: 'Verified Students', value: users.filter(u => u.kycStatus === 'approved').length, color: colors.blue, icon: '✓' },
                    { label: 'Campus Providers',  value: stats?.totalProviders || users.filter(u => u.role === 'provider' || u.role === 'both').length, color: colors.accent, icon: '🚘' },
                    { label: 'Campus Seekers',    value: stats?.totalSeekers   || users.filter(u => u.role === 'seeker' || u.role === 'both').length, color: colors.text, icon: '🎒' },
                  ].map(s => (
                    <View key={s.label} style={[styles.statCard, { borderColor: s.color + '44' }]}>
                      <Text style={{ fontSize: 20, marginBottom: 2 }}>{s.icon}</Text>
                      <Text style={[styles.statNum, { color: s.color }]}>{s.value}</Text>
                      <Text style={styles.statLabel}>{s.label}</Text>
                    </View>
                  ))}
                </View>

                {/* Campus Trust & Safety Policy Banner */}
                <View style={{ backgroundColor: colors.surface, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.border, padding: 16, marginBottom: 16 }}>
                  <Text style={{ color: colors.accent, fontSize: 14, fontWeight: '800', marginBottom: 6 }}>🛡️ Campus Safety Governance</Text>
                  <Text style={{ color: colors.text2, fontSize: 12, lineHeight: 18 }}>
                    • Only verified students with approved institutional KYC (Aadhar + College ID) can offer or seek rides.{'\n'}
                    • All provider vehicles require verified RC plate numbers.{'\n'}
                    • Stale rides are automatically cancelled after 3 hours of inactivity.{'\n'}
                    • Rides only match within verified corridor routes and college campuses.
                  </Text>
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>

      {/* ── DOCUMENT IMAGE PREVIEW MODAL ── */}
      <Modal
        visible={!!previewDoc}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewDoc(null)}
      >
        <View style={styles.previewOverlay}>
          <View style={styles.previewBox}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ color: colors.text, fontSize: 15, fontWeight: '800', flex: 1 }} numberOfLines={1}>
                {previewDoc?.title}
              </Text>
              <TouchableOpacity onPress={() => setPreviewDoc(null)} style={{ padding: 6 }}>
                <Text style={{ color: colors.text2, fontSize: 18, fontWeight: '800' }}>✕</Text>
              </TouchableOpacity>
            </View>

            {previewDoc?.url ? (
              <Image
                source={{ uri: previewDoc.url }}
                style={styles.previewImage}
                resizeMode="contain"
              />
            ) : (
              <View style={{ height: 260, justifyContent: 'center', alignItems: 'center' }}>
                <Text style={{ color: colors.text3, fontSize: 13 }}>No preview image available</Text>
              </View>
            )}
          </View>
        </View>
      </Modal>

      {/* ── USER FULL DETAILS MODAL ── */}
      <Modal
        visible={!!selectedUserDetail}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedUserDetail(null)}
      >
        <View style={styles.previewBackdrop}>
          <View style={[styles.previewCard, { maxHeight: '90%', padding: 0, overflow: 'hidden' }]}>
            {/* Header */}
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface2 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.accentDim, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: colors.accent }}>
                  <Text style={{ color: colors.accent, fontSize: 18, fontWeight: '800' }}>
                    {selectedUserDetail?.name ? selectedUserDetail.name.charAt(0).toUpperCase() : 'U'}
                  </Text>
                </View>
                <View>
                  <Text style={{ color: colors.text, fontSize: 16, fontWeight: '800' }}>{selectedUserDetail?.name}</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
                    <View style={{ backgroundColor: selectedUserDetail?.kycStatus === 'approved' ? 'rgba(0,230,118,0.15)' : 'rgba(255,160,0,0.15)', paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 4 }}>
                      <Text style={{ color: selectedUserDetail?.kycStatus === 'approved' ? colors.green : colors.accent, fontSize: 10, fontWeight: '800' }}>
                        {selectedUserDetail?.kycStatus === 'approved' ? '✓ Verified' : 'KYC: ' + (selectedUserDetail?.kycStatus || 'none')}
                      </Text>
                    </View>
                    <View style={{ backgroundColor: (selectedUserDetail?.isBlocked || selectedUserDetail?.blocked) ? 'rgba(255,82,82,0.15)' : 'rgba(0,230,118,0.15)', paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 4 }}>
                      <Text style={{ color: (selectedUserDetail?.isBlocked || selectedUserDetail?.blocked) ? colors.red : colors.green, fontSize: 10, fontWeight: '800' }}>
                        {(selectedUserDetail?.isBlocked || selectedUserDetail?.blocked) ? '🚫 Blocked' : 'Active'}
                      </Text>
                    </View>
                  </View>
                </View>
              </View>
              <TouchableOpacity onPress={() => setSelectedUserDetail(null)} style={{ padding: 6 }}>
                <Text style={{ color: colors.text2, fontSize: 18, fontWeight: '800' }}>✕</Text>
              </TouchableOpacity>
            </View>

            <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
              {/* Quick Actions Bar */}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {selectedUserDetail?.phone ? (
                  <TouchableOpacity
                    onPress={() => Linking.openURL(`tel:${selectedUserDetail.phone}`)}
                    style={{ flex: 1, backgroundColor: 'rgba(0, 168, 150,0.15)', borderWidth: 1, borderColor: colors.green, paddingVertical: 10, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }}
                    activeOpacity={0.75}
                  >
                    <Text style={{ fontSize: 14 }}>📞</Text>
                    <Text style={{ color: colors.green, fontSize: 12, fontWeight: '800' }}>Call</Text>
                  </TouchableOpacity>
                ) : null}
                {selectedUserDetail?.email ? (
                  <TouchableOpacity
                    onPress={() => Linking.openURL(`mailto:${selectedUserDetail.email}`)}
                    style={{ flex: 1, backgroundColor: 'rgba(79,163,224,0.15)', borderWidth: 1, borderColor: colors.blue, paddingVertical: 10, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }}
                    activeOpacity={0.75}
                  >
                    <Text style={{ fontSize: 14 }}>✉️</Text>
                    <Text style={{ color: colors.blue, fontSize: 12, fontWeight: '800' }}>Email</Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity
                  onPress={() => {
                    const isBlk = selectedUserDetail?.isBlocked || selectedUserDetail?.blocked;
                    RNAlert.alert(
                      isBlk ? 'Unblock User' : 'Block User',
                      `Are you sure you want to ${isBlk ? 'unblock' : 'block'} ${selectedUserDetail.name}?`,
                      [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: isBlk ? 'Unblock' : 'Block',
                          style: isBlk ? 'default' : 'destructive',
                          onPress: async () => {
                            await act(selectedUserDetail._id, isBlk ? 'unblock' : 'block', 'Admin action');
                            setSelectedUserDetail(prev => prev ? ({ ...prev, isBlocked: !isBlk, blocked: !isBlk }) : null);
                          }
                        },
                      ]
                    );
                  }}
                  disabled={acting[selectedUserDetail?._id]}
                  style={{ flex: 1, backgroundColor: (selectedUserDetail?.isBlocked || selectedUserDetail?.blocked) ? 'rgba(0, 168, 150,0.15)' : 'rgba(255,82,82,0.15)', borderWidth: 1, borderColor: (selectedUserDetail?.isBlocked || selectedUserDetail?.blocked) ? colors.green : colors.red, paddingVertical: 10, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }}
                  activeOpacity={0.75}
                >
                  <Text style={{ color: (selectedUserDetail?.isBlocked || selectedUserDetail?.blocked) ? colors.green : colors.red, fontSize: 12, fontWeight: '800' }}>
                    {acting[selectedUserDetail?._id] ? '…' : ((selectedUserDetail?.isBlocked || selectedUserDetail?.blocked) ? 'Unblock' : 'Block')}
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Personal & Campus Details */}
              <View style={{ backgroundColor: colors.surface2, borderRadius: radius.md, padding: 14, borderWidth: 1, borderColor: colors.border }}>
                <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 0.8, marginBottom: 10 }}>STUDENT & CAMPUS PROFILE</Text>
                
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ color: colors.text3, fontSize: 12 }}>College / Uni</Text>
                    <Text style={{ color: colors.text, fontSize: 12, fontWeight: '700' }}>{selectedUserDetail?.college || 'Campus Commuter'}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ color: colors.text3, fontSize: 12 }}>USN</Text>
                    <Text style={{ color: colors.text, fontSize: 12, fontWeight: '700' }}>{selectedUserDetail?.usn || 'Not Provided'}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ color: colors.text3, fontSize: 12 }}>Role</Text>
                    <Text style={{ color: colors.text, fontSize: 12, fontWeight: '700', textTransform: 'capitalize' }}>{selectedUserDetail?.role || 'Seeker'}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ color: colors.text3, fontSize: 12 }}>Gender</Text>
                    <Text style={{ color: colors.text, fontSize: 12, fontWeight: '700', textTransform: 'capitalize' }}>{selectedUserDetail?.gender || 'Not specified'}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ color: colors.text3, fontSize: 12 }}>Email</Text>
                    <Text style={{ color: colors.text, fontSize: 12, fontWeight: '700' }}>{selectedUserDetail?.email}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ color: colors.text3, fontSize: 12 }}>Phone</Text>
                    <Text style={{ color: colors.text, fontSize: 12, fontWeight: '700' }}>{selectedUserDetail?.phone || 'Not provided'}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ color: colors.text3, fontSize: 12 }}>Emergency Contact</Text>
                    <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '800' }}>{selectedUserDetail?.emergencyContact || 'Not set'}</Text>
                  </View>
                  {selectedUserDetail?.createdAt ? (
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ color: colors.text3, fontSize: 12 }}>Joined On</Text>
                      <Text style={{ color: colors.text, fontSize: 12, fontWeight: '700' }}>{new Date(selectedUserDetail.createdAt).toLocaleDateString()}</Text>
                    </View>
                  ) : null}
                </View>
              </View>

              {/* Registered Vehicles */}
              <View style={{ backgroundColor: colors.surface2, borderRadius: radius.md, padding: 14, borderWidth: 1, borderColor: colors.border }}>
                <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 0.8, marginBottom: 8 }}>🚗 REGISTERED VEHICLES</Text>
                {((selectedUserDetail?.vehicles && selectedUserDetail.vehicles.length > 0) || selectedUserDetail?.kycDocuments?.vehicleNumber) ? (
                  (selectedUserDetail.vehicles && selectedUserDetail.vehicles.length > 0 ? selectedUserDetail.vehicles : [{
                    vehicleNumber: selectedUserDetail.kycDocuments?.vehicleNumber,
                    vehicleName: selectedUserDetail.kycDocuments?.vehicleName || 'Vehicle',
                    vehicleType: selectedUserDetail.kycDocuments?.vehicleType || 'car',
                    status: selectedUserDetail.kycDocuments?.vehicleStatus || 'pending'
                  }]).map((v, idx) => (
                    <View key={idx} style={{ backgroundColor: colors.surface, padding: 10, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, marginBottom: 6 }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={{ color: colors.text, fontSize: 13, fontWeight: '800' }}>
                          {v.vehicleNumber} ({v.vehicleName || 'Vehicle'})
                        </Text>
                        <View style={{ backgroundColor: v.status === 'approved' ? 'rgba(0,230,118,0.15)' : 'rgba(255,160,0,0.15)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                          <Text style={{ color: v.status === 'approved' ? colors.green : colors.accent, fontSize: 10, fontWeight: '800' }}>
                            {v.status?.toUpperCase()}
                          </Text>
                        </View>
                      </View>
                      <Text style={{ color: colors.text3, fontSize: 11, marginTop: 2 }}>Type: {v.vehicleType?.toUpperCase() || 'CAR'}</Text>
                    </View>
                  ))
                ) : (
                  <Text style={{ color: colors.text3, fontSize: 12 }}>No vehicles registered for this user.</Text>
                )}
              </View>

              {/* Uploaded KYC Documents */}
              <View style={{ backgroundColor: colors.surface2, borderRadius: radius.md, padding: 14, borderWidth: 1, borderColor: colors.border }}>
                <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 0.8, marginBottom: 10 }}>🪪 VERIFICATION DOCUMENTS</Text>
                
                <View style={{ gap: 8 }}>
                  {/* Selfie */}
                  {selectedUserDetail?.kycDocuments?.selfie || selectedUserDetail?.profilePhoto ? (
                    <TouchableOpacity
                      onPress={() => setPreviewDoc({ title: `Live Selfie — ${selectedUserDetail.name}`, url: selectedUserDetail.kycDocuments?.selfie || selectedUserDetail.profilePhoto })}
                      style={styles.docInspectBtn}
                      activeOpacity={0.8}
                    >
                      <Text style={{ fontSize: 15 }}>🤳</Text>
                      <Text style={styles.docInspectText}>Live Front-Camera Selfie</Text>
                      <Text style={styles.docInspectAction}>Tap to view ↗</Text>
                    </TouchableOpacity>
                  ) : null}

                  {/* College ID Card */}
                  {selectedUserDetail?.kycDocuments?.collegeIdCard ? (
                    <TouchableOpacity
                      onPress={() => setPreviewDoc({ title: `College ID Card — ${selectedUserDetail.name}`, url: selectedUserDetail.kycDocuments.collegeIdCard })}
                      style={styles.docInspectBtn}
                      activeOpacity={0.8}
                    >
                      <Text style={{ fontSize: 15 }}>🎓</Text>
                      <Text style={styles.docInspectText}>College ID Card</Text>
                      <Text style={styles.docInspectAction}>Tap to view ↗</Text>
                    </TouchableOpacity>
                  ) : (
                    <View style={[styles.docInspectBtn, { opacity: 0.5 }]}>
                      <Text style={{ fontSize: 15 }}>🎓</Text>
                      <Text style={styles.docInspectText}>College ID: Not uploaded</Text>
                    </View>
                  )}

                  {/* Aadhar Card */}
                  {selectedUserDetail?.kycDocuments?.aadhar ? (
                    <TouchableOpacity
                      onPress={() => setPreviewDoc({ title: `Aadhar Card — ${selectedUserDetail.name}`, url: selectedUserDetail.kycDocuments.aadhar })}
                      style={styles.docInspectBtn}
                      activeOpacity={0.8}
                    >
                      <Text style={{ fontSize: 15 }}>🆔</Text>
                      <Text style={styles.docInspectText}>Aadhar Card</Text>
                      <Text style={styles.docInspectAction}>Tap to view ↗</Text>
                    </TouchableOpacity>
                  ) : (
                    <View style={[styles.docInspectBtn, { opacity: 0.5 }]}>
                      <Text style={{ fontSize: 15 }}>🆔</Text>
                      <Text style={styles.docInspectText}>Aadhar: Not uploaded</Text>
                    </View>
                  )}

                  {/* Driving License */}
                  {selectedUserDetail?.kycDocuments?.drivingLicense ? (
                    <TouchableOpacity
                      onPress={() => setPreviewDoc({ title: `Driving License — ${selectedUserDetail.name}`, url: selectedUserDetail.kycDocuments.drivingLicense })}
                      style={styles.docInspectBtn}
                      activeOpacity={0.8}
                    >
                      <Text style={{ fontSize: 15 }}>🚘</Text>
                      <Text style={styles.docInspectText}>Driving License</Text>
                      <Text style={styles.docInspectAction}>Tap to view ↗</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>

                {/* KYC Actions */}
                {selectedUserDetail?.kycStatus !== 'approved' && (
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
                    <TouchableOpacity
                      onPress={async () => {
                        await act(selectedUserDetail._id, 'approveKyc');
                        setSelectedUserDetail(prev => prev ? ({ ...prev, kycStatus: 'approved' }) : null);
                      }}
                      style={{ flex: 1, backgroundColor: colors.green, paddingVertical: 10, borderRadius: radius.md, alignItems: 'center' }}
                      activeOpacity={0.8}
                    >
                      <Text style={{ color: '#000', fontSize: 12, fontWeight: '800' }}>✓ Approve KYC</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={async () => {
                        await act(selectedUserDetail._id, 'rejectKyc');
                        setSelectedUserDetail(prev => prev ? ({ ...prev, kycStatus: 'rejected' }) : null);
                      }}
                      style={{ flex: 1, backgroundColor: colors.red, paddingVertical: 10, borderRadius: radius.md, alignItems: 'center' }}
                      activeOpacity={0.8}
                    >
                      <Text style={{ color: '#fff', fontSize: 12, fontWeight: '800' }}>✕ Reject KYC</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            </ScrollView>

            <TouchableOpacity
              onPress={() => setSelectedUserDetail(null)}
              style={styles.previewCloseBtn}
            >
              <Text style={{ color: '#000', fontWeight: '800', fontSize: 13 }}>Close Details</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

// ════════════════════════════════════════════════════════════════
//  RESET PASSWORD SCREEN (OTP flow)
// ════════════════════════════════════════════════════════════════
export function ResetPasswordScreen({ navigation }) {
  const { isDark } = useTheme();
  const STEP = { EMAIL: 'email', OTP: 'otp', PASSWORD: 'password', DONE: 'done' };
  const [step,       setStep]       = useState(STEP.EMAIL);
  const [email,      setEmail]      = useState('');
  const [otp,        setOtp]        = useState('');
  const [resetToken, setResetToken] = useState('');
  const [password,   setPassword]   = useState('');
  const [confirm,    setConfirm]    = useState('');
  const [loading,    setLoading]    = useState(false);
  const [error,      setError]      = useState('');

  const inp = { backgroundColor:colors.surface2, borderWidth:1, borderColor:colors.border, borderRadius:radius.md, color:colors.text, paddingHorizontal:14, paddingVertical:12, fontSize:14, marginBottom:12 };

  const sendOtp = async () => {
    if (!email.trim()) { setError('Enter your email'); return; }
    setError(''); setLoading(true);
    try {
      await api.forgotPassword(email.trim().toLowerCase());
      setStep(STEP.OTP);
    } catch (e) { setError(e.message || 'Failed to send OTP'); }
    finally { setLoading(false); }
  };

  const verifyOtp = async () => {
    if (otp.length < 4) { setError('Enter the OTP from your email'); return; }
    setError(''); setLoading(true);
    try {
      // Backend verifies OTP and returns a reset token
      const data = await api.resetPassword(otp, null); // adjust if your API differs
      setResetToken(otp); // fallback: use OTP as token
      setStep(STEP.PASSWORD);
    } catch (e) {
      setError(e.message || 'Invalid OTP');
    } finally { setLoading(false); }
  };

  const setNewPassword = async () => {
    if (password.length < 10) { setError('Password must be at least 10 characters'); return; }
    if (password.length > 128) { setError('Password must not exceed 128 characters'); return; }
    if (password !== confirm) { setError('Passwords do not match'); return; }
    setError(''); setLoading(true);
    try {
      await api.resetPassword(resetToken, password);
      setStep(STEP.DONE);
    } catch (e) { setError(e.message || 'Failed to reset password'); }
    finally { setLoading(false); }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: isDark ? colors.bg : '#F4F7FA' }]} edges={['top']}>
      <TopHeader title="Reset Password" subtitle="Account Security" showBack={true} showNotification={false} />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: 280 }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={true}
        >
          <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 22, fontWeight: '800', marginBottom: 6, marginTop: 4 }}>🔐 Reset Password</Text>
          <Alert message={error} />

          {step === STEP.EMAIL && (
            <>
              <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 13, marginBottom: 16 }}>Enter your college email. We'll send an OTP.</Text>
              <TextInput style={[inp, { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', color: isDark ? '#F8FAFC' : '#102A43', borderColor: isDark ? colors.border : '#cbd5e1' }]} value={email} onChangeText={setEmail} placeholder="you@college.edu" placeholderTextColor={isDark ? colors.text3 : '#64748b'} keyboardType="email-address" autoCapitalize="none" />
              <Btn label="Send OTP →" onPress={sendOtp} loading={loading} />
            </>
          )}
          {step === STEP.OTP && (
            <>
              <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 13, marginBottom: 16 }}>Enter the OTP sent to {email}</Text>
              <TextInput style={[inp, { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', color: isDark ? '#F8FAFC' : '#102A43', borderColor: isDark ? colors.border : '#cbd5e1' }]} value={otp} onChangeText={setOtp} placeholder="6-digit OTP" placeholderTextColor={isDark ? colors.text3 : '#64748b'} keyboardType="number-pad" maxLength={6} />
              <Btn label="Verify OTP →" onPress={verifyOtp} loading={loading} />
            </>
          )}
          {step === STEP.PASSWORD && (
            <>
              <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 13, marginBottom: 16 }}>Enter your new password</Text>
              <TextInput style={[inp, { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', color: isDark ? '#F8FAFC' : '#102A43', borderColor: isDark ? colors.border : '#cbd5e1' }]} value={password} onChangeText={setPassword} placeholder="New password (min 6 chars)" placeholderTextColor={isDark ? colors.text3 : '#64748b'} secureTextEntry />
              <TextInput style={[inp, { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', color: isDark ? '#F8FAFC' : '#102A43', borderColor: isDark ? colors.border : '#cbd5e1' }]} value={confirm}  onChangeText={setConfirm}  placeholder="Confirm new password"       placeholderTextColor={isDark ? colors.text3 : '#64748b'} secureTextEntry />
              <Btn label="Reset Password" onPress={setNewPassword} loading={loading} />
            </>
          )}
          {step === STEP.DONE && (
            <View style={{ alignItems: 'center', paddingTop: 24 }}>
              <Text style={{ fontSize: 52, marginBottom: 16 }}>✅</Text>
              <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 20, fontWeight: '800', marginBottom: 8 }}>Password Reset!</Text>
              <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 13, marginBottom: 24 }}>You can now log in with your new password.</Text>
              <Btn label="Go to Login" onPress={() => navigation.navigate('Login')} style={{ width: '100%' }} />
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// ════════════════════════════════════════════════════════════════
//  PRE-RIDE CHECKLIST SCREEN
// ════════════════════════════════════════════════════════════════
export const PRERIDE_CHECKLIST_ITEMS = [
  { key: 'matchDriver',   label: 'I verified the provider name, USN & campus identity' },
  { key: 'vehicleNumber', label: 'I matched the vehicle registration plate & model' },
  { key: 'gearSafety',    label: 'I am wearing helmet/seatbelt & confirmed pickup/drop + SOS' },
];
const CHECKS = PRERIDE_CHECKLIST_ITEMS;

export function PreRideChecklistScreen({ route, navigation }) {
  const { isDark } = useTheme();
  const rideId = route?.params?.rideId;
  const { user } = useAuth();
  const [checks, setChecks] = useState(Object.fromEntries(CHECKS.map(c => [c.key, false])));
  const [rideDetails, setRideDetails] = useState(null);
  const [bookingStatus, setBookingStatus] = useState('checking'); // 'accepted' | 'pending' | 'rejected' | 'none'
  const [starting, setStarting] = useState(false);
  const done    = Object.values(checks).filter(Boolean).length;
  const allDone = done === CHECKS.length;

  const isDriver = rideDetails && (
    (rideDetails.providerId?._id && rideDetails.providerId._id === user?._id) ||
    rideDetails.providerId === user?._id ||
    rideDetails.providerName === user?.name
  );

  const [isChecklistSaved, setIsChecklistSaved] = useState(false);

  useEffect(() => {
    if (!rideId) return;
    const uid = user?._id || user?.userId || user?.id || 'user';
    const storageKey = `@checklist_done_${rideId}_${uid}`;
    const itemsKey = `@checklist_items_${rideId}_${uid}`;
    AsyncStorage.getItem(storageKey).then(val => {
      if (val === 'true') {
        setChecks(Object.fromEntries(CHECKS.map(c => [c.key, true])));
        setIsChecklistSaved(true);
      } else {
        AsyncStorage.getItem(itemsKey).then(raw => {
          if (raw) {
            try {
              const parsed = JSON.parse(raw);
              if (parsed && typeof parsed === 'object') {
                setChecks(prev => ({ ...prev, ...parsed }));
              }
            } catch {}
          }
        }).catch(() => {});
      }
    }).catch(() => {});

    const sub = DeviceEventEmitter.addListener('CHECKLIST_COMPLETED', (payload) => {
      if (!payload?.rideId || String(payload.rideId) !== String(rideId)) return;
      if (payload.completed !== false) {
        setChecks(Object.fromEntries(CHECKS.map(c => [c.key, true])));
        setIsChecklistSaved(true);
      } else if (payload.checks) {
        setChecks(prev => ({ ...prev, ...payload.checks }));
      }
    });
    return () => sub.remove();
  }, [rideId, user?._id, user?.userId, user?.id]);

  useEffect(() => {
    if (rideId) {
      api.getRideById(rideId).then(r => setRideDetails(r)).catch(() => {});
      api.getMyBookings().then(bookings => {
        const bList = Array.isArray(bookings) ? bookings : bookings?.bookings || [];
        const myB = bList.find(b => String(b.rideId?._id || b.rideId) === String(rideId) && !['cancelled', 'rejected'].includes(b.status));
        if (myB) {
          setBookingStatus(myB.status);
          if (myB.checklistCompleted) {
            setChecks(Object.fromEntries(CHECKS.map(c => [c.key, true])));
            setIsChecklistSaved(true);
          }
        } else {
          setBookingStatus('none');
        }
      }).catch(() => {
        setBookingStatus('none');
      });
    }
  }, [rideId]);

  const handleProceed = async () => {
    if (!isDriver && bookingStatus !== 'accepted') {
      RNAlert.alert('Cannot Proceed', bookingStatus === 'rejected' ? 'This ride request was declined by the provider.' : 'Please wait for the provider to accept your booking request first.');
      return;
    }
    if (!allDone) return;
    if (!rideId) { navigation.goBack(); return; }

    const uid = user?._id || user?.userId || user?.id || 'user';
    const storageKey = `@checklist_done_${rideId}_${uid}`;
    await AsyncStorage.setItem(storageKey, 'true').catch(() => {});
    await AsyncStorage.setItem(`@checklist_items_${rideId}_${uid}`, JSON.stringify(checks)).catch(() => {});
    setIsChecklistSaved(true);
    DeviceEventEmitter.emit('CHECKLIST_COMPLETED', { rideId, checks });
    DeviceEventEmitter.emit('ACTIVE_TRIP_UPDATED', { rideId });

    if (isDriver) {
      // Provider starts the ride
      setStarting(true);
      try {
        await api.startRide(rideId);
        navigation.replace('LiveTracking', { rideId });
      } catch (err) {
        RNAlert.alert('Cannot Start Ride', err.message || 'Wait for passenger to complete safety checklist before starting.');
      } finally {
        setStarting(false);
      }
    } else {
      // Seeker completes checklist - submit then allow tracking
      setStarting(true);
      try {
        await api.submitChecklist(rideId, { seekerCompleted: true, checklist: checks });
        RNAlert.alert(
          'Checklist Submitted ✓',
          'Your safety checklist has been verified and submitted! Tap "Track My Ride" to follow your buddy live.'
        );
      } catch (err) {
        console.log('Submit checklist note:', err?.message);
        RNAlert.alert(
          'Checklist Saved ✓',
          'Your safety checklist is saved! You can now track your buddy live.'
        );
      } finally {
        setStarting(false);
      }
    }
  };

  const getButtonLabel = () => {
    if (!isDriver && bookingStatus === 'rejected') return '✕ Request Declined by Provider';
    if (!isDriver && bookingStatus === 'pending') return '⏳ Waiting for Provider Acceptance';
    if (!allDone) return `${done}/${CHECKS.length} checked — please verify all`;
    if (isDriver) return '🏁 Everything Checked — Start Ride Now →';
    return '✓ Submit Safety Checklist';
  };

  const handleCancel = () => {
    if (!rideId) { navigation.goBack(); return; }
    RNAlert.alert(
      isDriver ? '❌ Cancel Ride' : '❌ Cancel Booking',
      isDriver
        ? 'Are you sure you want to cancel this ride? All matched passengers will be notified.'
        : 'Are you sure you want to cancel your booking for this ride?',
      [
        { text: 'Keep Ride', style: 'cancel' },
        {
          text: 'Yes, Cancel',
          style: 'destructive',
          onPress: async () => {
            try {
              if (isDriver) {
                await api.cancelRide(rideId, 'Cancelled by driver');
              } else {
                await api.cancelRide(rideId, 'Cancelled by passenger');
              }
              navigation.navigate('Home');
              RNAlert.alert('Cancelled', isDriver ? 'Ride has been cancelled.' : 'Booking has been cancelled.');
            } catch (err) {
              RNAlert.alert('Error', err.message || 'Failed to cancel');
            }
          }
        }
      ]
    );
  };

  const isLocked = isChecklistSaved || (!isDriver && (rideDetails?.myBooking?.checklistCompleted || rideDetails?.status === 'completed')) || (isDriver && (rideDetails?.status === 'in-progress' || rideDetails?.status === 'completed'));

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: isDark ? colors.bg : '#F4F7FA' }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={{ marginBottom: 16 }}>
          <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 14 }}>← Back</Text>
        </TouchableOpacity>
        <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 22, fontWeight: '800', marginBottom: 4 }}>🛡️ Pre-Ride Safety Checklist</Text>
        <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 13, marginBottom: spacing.md }}>
          {isDriver
            ? 'Confirm safety checks before giving the option to start the ride for your buddies.'
            : 'Verify your assigned ride details and safety checks before departure.'}
        </Text>

        {/* Locked banner if already verified */}
        {isLocked && (
          <View style={{ backgroundColor: 'rgba(0,230,118,0.12)', borderWidth: 1, borderColor: colors.green, borderRadius: radius.md, padding: 12, marginBottom: 14, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={{ fontSize: 18 }}>🔒</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.green, fontSize: 13, fontWeight: '800' }}>Checklist Verified & Locked</Text>
              <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 11.5, marginTop: 2 }}>
                Safety checklist has been verified. For campus safety, checklist cannot be altered once verified.
              </Text>
            </View>
          </View>
        )}

        {/* If Seeker's booking was rejected */}
        {!isDriver && bookingStatus === 'rejected' && (
          <View style={{ backgroundColor: 'rgba(239, 68, 68, 0.12)', borderWidth: 1.5, borderColor: colors.red, borderRadius: radius.md, padding: 14, marginBottom: 16 }}>
            <Text style={{ color: colors.red, fontWeight: '800', fontSize: 13 }}>❌ Ride Request Declined</Text>
            <Text style={{ color: colors.text, fontSize: 12, marginTop: 4 }}>
              The provider has declined your booking request for this ride. You cannot complete the safety checklist.
            </Text>
          </View>
        )}

        {/* If Seeker's booking is still pending */}
        {!isDriver && bookingStatus === 'pending' && (
          <View style={{ backgroundColor: 'rgba(0, 168, 150, 0.12)', borderWidth: 1.5, borderColor: colors.accent, borderRadius: radius.md, padding: 14, marginBottom: 16 }}>
            <Text style={{ color: colors.accent, fontWeight: '800', fontSize: 13 }}>⏳ Request Pending Acceptance</Text>
            <Text style={{ color: colors.text, fontSize: 12, marginTop: 4 }}>
              Please wait until the provider accepts your request. Vehicle details and checklist verification will unlock once accepted.
            </Text>
          </View>
        )}

        {/* Seeker Pickup Location Card on top of checklist for Provider */}
        {isDriver && rideDetails && (
          <View style={{
            backgroundColor: isDark ? 'rgba(0,229,255,0.08)' : '#f0fdf4',
            borderWidth: 1,
            borderColor: isDark ? '#00E5FF' : '#86efac',
            borderRadius: radius.md,
            padding: 12,
            marginBottom: 14,
          }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
              <Text style={{ color: isDark ? '#00E5FF' : '#059669', fontSize: 11, fontWeight: '800', letterSpacing: 0.5 }}>
                📍 SEEKER PICKUP LOCATION
              </Text>
            </View>
            <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 13, fontWeight: '700', marginBottom: 2 }}>
              Buddy Pickup Point
            </Text>
            <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 12, marginBottom: 8 }} numberOfLines={2}>
              {rideDetails?.pickup?.name || rideDetails?.pickup?.address || 'Pickup Spot'}
            </Text>
            <TouchableOpacity
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                backgroundColor: isDark ? 'rgba(0,229,255,0.15)' : '#e0f2fe',
                borderWidth: 1,
                borderColor: isDark ? '#00E5FF' : '#0284c7',
                borderRadius: radius.md,
                paddingHorizontal: 12,
                paddingVertical: 7,
                alignSelf: 'flex-start',
                gap: 6,
              }}
              onPress={() => {
                const loc = rideDetails?.pickup;
                const coords = loc?.coordinates;
                const lat = Array.isArray(coords) ? coords[1] : (loc?.lat || loc?.latitude);
                const lng = Array.isArray(coords) ? coords[0] : (loc?.lng || loc?.longitude);
                const query = (lat && lng) ? `${lat},${lng}` : encodeURIComponent(loc?.name || loc?.address || 'Pickup');
                openGoogleMaps({ query });
              }}
              activeOpacity={0.75}
            >
              <Text style={{ fontSize: 13 }}>🗺️</Text>
              <Text style={{ color: isDark ? '#00E5FF' : '#0369a1', fontSize: 11.5, fontWeight: '800' }}>
                Seeker Location Map →
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Assigned Ride & Driver Info Card — Revealed ONLY when provider accepted (or if user is driver) */}
        {rideDetails && (isDriver || bookingStatus === 'accepted') && (
          <View style={{ backgroundColor: isDark ? '#10141e' : '#ffffff', borderWidth: 1, borderColor: isDark ? colors.accent : '#cbd5e1', borderRadius: radius.lg, padding: 14, marginBottom: 16 }}>
            <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 0.8, marginBottom: 6 }}>ASSIGNED RIDE DETAILS</Text>
            <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 15, fontWeight: '700' }}>
              🪪 USN: {getDisplayUSN(rideDetails.providerId || rideDetails.providerUsn, 'Buddy')} • 🏫 {rideDetails.college || 'Campus'}
            </Text>
            <Text style={{ color: colors.accent, fontSize: 13, fontWeight: '800', marginTop: 4 }}>
              🚘 {rideDetails.vehicleName || 'Vehicle'} ({rideDetails.vehicleNumber || rideDetails.providerId?.kycDocuments?.vehicleNumber || rideDetails.providerId?.vehicleNumber || 'Verified Vehicle'})
            </Text>
            <Text style={{ color: colors.text3, fontSize: 12, marginTop: 4 }}>
              Status: <Text style={{ color: rideDetails.status === 'in-progress' ? colors.green : colors.accent, fontWeight: '700' }}>
                {rideDetails.status === 'in-progress' ? '🟢 In Progress (Live)' : '⏳ Pre-Departure (Not Started)'}
              </Text>
            </Text>
          </View>
        )}

        {/* Progress bar */}
        <View style={[styles.progressBg, { backgroundColor: isDark ? '#1B3047' : '#e2e8f0' }]}>
          <View style={[styles.progressFill, { width: `${(done / CHECKS.length) * 100}%` }]} />
        </View>
        <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 12, marginBottom: spacing.md }}>{done} / {CHECKS.length} completed</Text>

        {CHECKS.map(c => (
          <TouchableOpacity
            key={c.key}
            disabled={isLocked}
            onPress={() => {
              if (isLocked) return;
              setChecks(ch => {
                const next = { ...ch, [c.key]: !ch[c.key] };
                const uid = user?._id || user?.userId || user?.id || 'user';
                if (rideId) {
                  AsyncStorage.setItem(`@checklist_items_${rideId}_${uid}`, JSON.stringify(next)).catch(() => {});
                  DeviceEventEmitter.emit('CHECKLIST_COMPLETED', { rideId, checks: next, completed: false });
                }
                return next;
              });
            }}
            style={[styles.checkRow, checks[c.key] && styles.checkRowDone, isLocked && { opacity: 0.88 }]}
          >
            <View style={[styles.checkBox, checks[c.key] && styles.checkBoxDone]}>
              {checks[c.key] && <Text style={{ color: colors.btnText, fontWeight: '800', fontSize: 12 }}>✓</Text>}
            </View>
            <Text style={[styles.checkLabel, checks[c.key] && { color: isDark ? '#F8FAFC' : '#102A43' }]}>{c.label}</Text>
          </TouchableOpacity>
        ))}

        <Btn
          label={isLocked ? (isDriver ? '🏁 Start Ride Now →' : '📍 Track My Ride →') : getButtonLabel()}
          onPress={isLocked ? () => navigation.replace('LiveTracking', { rideId }) : handleProceed}
          disabled={!isLocked && (!allDone || starting || (!isDriver && bookingStatus !== 'accepted'))}
          loading={starting}
          style={{ marginTop: spacing.md }}
        />

        <TouchableOpacity
          onPress={handleCancel}
          style={{
            marginTop: 12,
            paddingVertical: 12,
            alignItems: 'center',
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: colors.red + '55',
            backgroundColor: 'rgba(255,82,82,0.08)'
          }}
          activeOpacity={0.8}
        >
          <Text style={{ color: colors.red, fontSize: 13, fontWeight: '700' }}>
            {isDriver ? '❌ Cancel Ride Before Departure' : '❌ Cancel My Booking'}
          </Text>
        </TouchableOpacity>
      </ScrollView>
      <FloatingChatBot />
    </SafeAreaView>
  );
}

// ════════════════════════════════════════════════════════════════
//  CONTACT SUPPORT SCREEN
// ════════════════════════════════════════════════════════════════
const FAQS = [
  { q: 'How do I reset my password?',     a: "Go to login and tap 'Forgot Password'. Enter your college email and we'll send an OTP." },
  { q: 'My booking is not showing up',     a: 'Go to My Bookings and pull to refresh. Check your internet connection.' },
  { q: 'Why is my KYC pending?',           a: 'KYC is reviewed by admins within 24–48 hours. You\'ll get a notification once approved.' },
  { q: 'Can I cancel a booking?',          a: 'Yes — go to My Bookings, find the booking and tap Cancel.' },
  { q: 'I didn\'t receive my OTP',         a: 'Check your spam folder. Use your college email. Wait 2 mins and try resend.' },
  { q: 'How do I report a safety issue?',  a: 'Go to Report Incident from the dashboard. For emergencies, use the SOS button in live tracking.' },
  { q: 'Why can\'t I start my ride?',      a: 'Accept at least one booking request first. Go to Ride Requests and accept a booking.' },
];

export function ContactSupportScreen({ navigation }) {
  const { user } = useAuth();
  const { isDark } = useTheme();
  const [openFaq,  setOpenFaq]  = useState(null);
  const [subject,  setSubject]  = useState('');
  const [message,  setMessage]  = useState('');
  const [attachments, setAttachments] = useState([]);
  const [uploadingAtt, setUploadingAtt] = useState(false);
  const [sending,  setSending]  = useState(false);
  const [sent,     setSent]     = useState(false);
  const [error,    setError]    = useState('');

  const handleAttachPhoto = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (perm.status !== 'granted') {
        RNAlert.alert('Permission needed', 'Allow photo library access to attach screenshots.');
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.8 });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      setUploadingAtt(true);
      const uploaded = await uploadMediaAssetWithRetry(asset.uri, { type: 'image', visibility: 'support' });
      setAttachments(prev => [
        ...prev.slice(0, 4),
        {
          name: asset.fileName || `support_${Date.now()}.jpg`,
          type: 'image',
          publicId: uploaded.publicId,
          resourceType: uploaded.resourceType || 'image',
          url: uploaded.url || '',
        },
      ]);
    } catch (e) {
      RNAlert.alert('Upload Failed', e.message || 'Could not attach image.');
    } finally {
      setUploadingAtt(false);
    }
  };

  const handleAttachFile = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      setUploadingAtt(true);
      const isImg = (asset.mimeType || '').startsWith('image/');
      const uploaded = await uploadMediaAssetWithRetry(asset.uri, { type: isImg ? 'image' : 'pdf', visibility: 'support' });
      setAttachments(prev => [
        ...prev.slice(0, 4),
        {
          name: asset.name || `file_${Date.now()}`,
          type: isImg ? 'image' : 'file',
          publicId: uploaded.publicId,
          resourceType: uploaded.resourceType || (isImg ? 'image' : 'raw'),
          url: uploaded.url || '',
        },
      ]);
    } catch (e) {
      RNAlert.alert('Upload Failed', e.message || 'Could not attach file.');
    } finally {
      setUploadingAtt(false);
    }
  };

  const send = async () => {
    if (!subject.trim() || !message.trim()) { setError('Fill in subject and message'); return; }
    setSending(true); setError('');
    try {
      const token = await api.getToken();
      await fetch(`${api.API_BASE}/api/auth/contact-support`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          fromName:  user?.name    || 'App User',
          fromEmail: user?.email   || 'unknown',
          college:   user?.college || '',
          role:      user?.role    || '',
          subject, message,
          attachments,
        }),
      });
      setSent(true);
    } catch (e) { setError(e.message || 'Failed to send. Email us at admin@hogo.company'); }
    finally { setSending(false); }
  };

  const inp = {
    backgroundColor: isDark ? '#141a26' : '#ffffff',
    borderWidth: 1,
    borderColor: isDark ? '#222b3e' : '#cbd5e1',
    borderRadius: radius.md,
    color: isDark ? '#F8FAFC' : '#102A43',
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    marginBottom: 12,
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: isDark ? colors.bg : '#F4F7FA' }} edges={['top']}>
      <TopHeader title="Contact Support" subtitle="Help & FAQ" showBack={true} />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 64 : 0}
      >
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: 320 }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={true}
        >
          <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 22, fontWeight: '800', marginBottom: 4 }}>📞 Contact Support</Text>
          <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 13, marginBottom: spacing.lg }}>We typically respond within 24 hours • admin@hogo.company</Text>

          {/* FAQ */}
          <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 12, fontWeight: '700', marginBottom: 10 }}>FREQUENTLY ASKED QUESTIONS</Text>
          {FAQS.map((f, i) => (
            <TouchableOpacity
              key={i}
              style={[
                styles.faqRow,
                {
                  backgroundColor: isDark ? '#142536' : '#FFFFFF',
                  borderColor: isDark ? '#223A54' : '#e2e8f0',
                  borderWidth: 1,
                }
              ]}
              onPress={() => setOpenFaq(openFaq === i ? null : i)}
            >
              <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 13, flex: 1, fontWeight: '600' }}>{f.q}</Text>
              <Text style={{ color: isDark ? colors.text3 : '#64748b', fontSize: 16 }}>{openFaq === i ? '▲' : '▼'}</Text>
              {openFaq === i && (
                <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 13, marginTop: 8, lineHeight: 19, width: '100%' }}>{f.a}</Text>
              )}
            </TouchableOpacity>
          ))}

          {/* Contact form */}
          <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 12, fontWeight: '700', marginTop: spacing.lg, marginBottom: 10 }}>SEND A MESSAGE</Text>
          <Alert message={error} />
          {sent ? (
            <Alert message="Message sent! We'll get back to you within 24 hours." type="success" />
          ) : (
            <>
              <TextInput
                style={inp}
                value={subject}
                onChangeText={setSubject}
                placeholder="Subject"
                placeholderTextColor={isDark ? '#8b96b0' : '#94a3b8'}
                cursorColor="#007F73"
              />
              <TextInput
                style={[inp, { height: 100, textAlignVertical: 'top' }]}
                value={message}
                onChangeText={setMessage}
                placeholder="Describe your issue in detail…"
                placeholderTextColor={isDark ? '#8b96b0' : '#94a3b8'}
                cursorColor="#007F73"
                multiline
                maxLength={1000}
              />

              {/* Attachment Picker */}
              <View style={{ flexDirection: 'row', gap: 10, marginBottom: 12 }}>
                <TouchableOpacity
                  onPress={handleAttachPhoto}
                  disabled={uploadingAtt}
                  activeOpacity={0.75}
                  style={{
                    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
                    paddingVertical: 10, borderRadius: radius.md, borderWidth: 1,
                    borderColor: isDark ? '#2a3548' : '#cbd5e1', backgroundColor: isDark ? '#141a26' : '#F4F7FA',
                  }}
                >
                  <Text style={{ fontSize: 15 }}>🖼️</Text>
                  <Text style={{ color: isDark ? colors.text2 : '#334155', fontSize: 12.5, fontWeight: '700' }}>Attach Photo</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleAttachFile}
                  disabled={uploadingAtt}
                  activeOpacity={0.75}
                  style={{
                    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
                    paddingVertical: 10, borderRadius: radius.md, borderWidth: 1,
                    borderColor: isDark ? '#2a3548' : '#cbd5e1', backgroundColor: isDark ? '#141a26' : '#F4F7FA',
                  }}
                >
                  <Text style={{ fontSize: 15 }}>📎</Text>
                  <Text style={{ color: isDark ? colors.text2 : '#334155', fontSize: 12.5, fontWeight: '700' }}>Attach File</Text>
                </TouchableOpacity>
              </View>
              {uploadingAtt && <ActivityIndicator size="small" color={colors.accent} style={{ marginBottom: 10 }} />}
              {attachments.map((att, idx) => (
                <View key={idx} style={{
                  flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                  paddingHorizontal: 12, paddingVertical: 8, marginBottom: 8, borderRadius: radius.md,
                  backgroundColor: isDark ? '#141a26' : '#f1f5f9', borderWidth: 1, borderColor: colors.green,
                }}>
                  <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 12, flex: 1, marginRight: 8 }} numberOfLines={1}>
                    {att.type === 'image' ? '🖼️' : '📄'} {att.name}
                  </Text>
                  <TouchableOpacity onPress={() => setAttachments(prev => prev.filter((_, i) => i !== idx))} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <Text style={{ color: colors.red, fontSize: 14, fontWeight: '800' }}>✕</Text>
                  </TouchableOpacity>
                </View>
              ))}

              <Btn label={sending ? 'Sending…' : '📩 Send Message'} onPress={send} loading={sending || uploadingAtt} />
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// ════════════════════════════════════════════════════════════════
//  Shared styles
// ════════════════════════════════════════════════════════════════
const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: spacing.md, paddingBottom: 48 },

  summaryCard: { backgroundColor: colors.surface, borderRadius: radius.xl, borderWidth:1, borderColor:colors.border, padding:28, alignItems:'center', marginBottom:spacing.md },
  bigNum: { color: colors.accent, fontSize: 60, fontWeight: '800', lineHeight: 68 },

  addRatingBtn: { backgroundColor: colors.accentDim, borderRadius: radius.md, borderWidth:1, borderColor:colors.accent+'44', padding:12, alignItems:'center', marginBottom:spacing.md },
  addRatingBtnText: { color: colors.accent, fontWeight:'700', fontSize:14 },

  formCard: { backgroundColor:colors.surface2, borderRadius:radius.xl, borderWidth:1, borderColor:colors.border, padding:spacing.md, marginBottom:spacing.md },
  rideChip: { borderRadius:radius.md, borderWidth:1.5, borderColor:colors.border, padding:10, marginBottom:6 },
  rideChipActive: { borderColor:colors.accent, backgroundColor:colors.accentDim },

  ratingCard: { backgroundColor:colors.surface, borderRadius:radius.xl, borderWidth:1, borderColor:colors.border, padding:spacing.md, marginBottom:10 },

  input: { backgroundColor:colors.surface2, borderWidth:1, borderColor:colors.border, borderRadius:radius.md, color:colors.text, paddingHorizontal:14, paddingVertical:12, fontSize:14, marginBottom:12 },

  tabChip: { borderRadius:radius.full, borderWidth:1.5, borderColor:colors.border, paddingHorizontal:14, paddingVertical:8 },
  tabChipActive: { borderColor:colors.accent, backgroundColor:colors.accentDim },
  tabChipText: { color:colors.text2, fontSize:13, fontWeight:'600' },
  tabChipTextActive: { color:colors.accent },

  roleFilterChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.full, backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border },
  roleFilterChipActive: { borderColor: colors.accent, backgroundColor: colors.accentDim },
  roleFilterChipText: { color: colors.text3, fontSize: 11, fontWeight: '700' },
  roleFilterChipTextActive: { color: colors.accent },

  statCard: { width:'47%', backgroundColor:colors.surface, borderRadius:radius.lg, borderWidth:1, padding:16, alignItems:'center' },
  statNum:  { fontSize:32, fontWeight:'800', marginBottom:4 },
  statLabel:{ color:colors.text2, fontSize:12 },

  userCard: { flexDirection:'row', alignItems:'center', gap:12, backgroundColor:colors.surface, borderRadius:radius.lg, borderWidth:1, borderColor:colors.border, padding:12, marginBottom:8 },
  userActionBtn: { borderRadius:radius.md, borderWidth:1.5, paddingHorizontal:12, paddingVertical:6 },

  kycCard: { backgroundColor:colors.surface, borderRadius:radius.xl, borderWidth:1, borderColor:colors.border, padding:spacing.md, marginBottom:10 },
  kycBtn:  { flex:1, borderRadius:radius.md, borderWidth:1, padding:10, alignItems:'center' },
  kycCardNew: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: 14,
  },
  docInspectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  docInspectText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
  },
  docInspectAction: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  kycActionBtn: {
    flex: 1,
    borderRadius: radius.md,
    borderWidth: 1.5,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.85)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.md,
  },
  previewBox: {
    width: '100%',
    maxHeight: '90%',
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: spacing.md,
    borderWidth: 1.5,
    borderColor: colors.accent,
  },
  previewImage: {
    width: '100%',
    height: 380,
    borderRadius: radius.md,
    backgroundColor: '#000',
    marginBottom: 12,
  },
  previewCloseBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.lg,
    paddingVertical: 12,
    alignItems: 'center',
    width: '100%',
  },

  progressBg:   { height:6, backgroundColor:colors.surface2, borderRadius:3, marginBottom:8 },
  progressFill: { height:6, backgroundColor:colors.accent, borderRadius:3 },
  checkRow:   { flexDirection:'row', alignItems:'center', gap:12, backgroundColor:colors.surface2, borderRadius:radius.lg, borderWidth:1.5, borderColor:colors.border, padding:14, marginBottom:10 },
  checkRowDone: { borderColor:colors.green+'55', backgroundColor:'rgba(0, 168, 150,0.06)' },
  checkBox:     { width:22, height:22, borderRadius:6, borderWidth:2, borderColor:colors.border, alignItems:'center', justifyContent:'center' },
  checkBoxDone: { backgroundColor:colors.accent, borderColor:colors.accent },
  checkLabel:   { color:colors.text2, fontSize:13, flex:1 },

  faqRow: { backgroundColor:colors.surface2, borderRadius:radius.lg, borderWidth:1, borderColor:colors.border, padding:14, marginBottom:8, flexDirection:'row', flexWrap:'wrap', alignItems:'flex-start', gap:4 },
});
