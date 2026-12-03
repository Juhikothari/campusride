import React, { useState, useEffect } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity,
  StyleSheet, ActivityIndicator, Alert as RNAlert, RefreshControl, Linking,
  DeviceEventEmitter, Modal, TextInput,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { Alert, EmptyState, Btn } from '../components/UI';
import TopHeader from '../components/TopHeader';
import FloatingChatBot from '../components/FloatingChatBot';
import CancelReasonModal from '../components/CancelReasonModal';
// PickupCodeBox removed
import { colors, spacing, radius } from '../theme';
import * as api from '../services/api';
import { subscribeToNotifications } from '../hooks/useSocket';
import { getDisplayUSN } from '../utils/usn';
import { formatDateDMY } from '../utils/date';

const STATUS_COLOR = {
  pending:   colors.accent,
  accepted:  colors.green,
  rejected:  colors.red,
  cancelled: colors.text3,
};
const STATUS_ICON = { pending: '⏳', accepted: '✅', rejected: '❌', cancelled: '🚫' };
const VEHICLE_ICON = { motorcycle: '🏍️', car: '🚗', suv: '🚙', xuv: '🛻' };

const CANCELLATION_REASONS = [
  'Change in Plans',
  'Found Another Ride',
  'Rider Delay',
  'Pickup / Destination Changed',
  'Safety Concerns',
  'Emergency / Personal Reason',
  'Other Reason',
];

function getAddr(field) {
  if (!field) return '—';
  if (typeof field === 'string') return field.trim() || '—';
  if (field.address?.trim()) return field.address.trim();
  if (field.name?.trim()) return field.name.trim();
  if (field.coordinates?.length === 2) {
    const [lng, lat] = field.coordinates;
    const nLat = Number(lat);
    const nLng = Number(lng);
    if (Number.isFinite(nLat) && Number.isFinite(nLng) && (Math.abs(nLat) > 0.01 || Math.abs(nLng) > 0.01)) {
      return `${nLat.toFixed(3)}°N, ${nLng.toFixed(3)}°E`;
    }
  }
  return '—';
}

function fmtDate(d) {
  return formatDateDMY(d);
}

export default function MyBookingsScreen({ navigation }) {
  const { user } = useAuth();
  const { isDark } = useTheme();
  const canViewBookings = Boolean(user);

  const [bookings,    setBookings]    = useState([]);
  const [loading,     setLoading]     = useState(true);
  const [refreshing,  setRefreshing]  = useState(false);
  const [error,       setError]       = useState('');
  const [selectedBookingId, setSelectedBookingId] = useState(null);
  const [expandedBookings, setExpandedBookings] = useState({});
  const [showAllBookings, setShowAllBookings] = useState(false);
  const [cancelModalBooking, setCancelModalBooking] = useState(null);
  const [selectedReason, setSelectedReason] = useState(CANCELLATION_REASONS[0]);
  const [customReason, setCustomReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  const bookingPriority = (b) => {
    const ride = b?.rideId && typeof b.rideId === 'object' ? b.rideId : null;
    const isCancelled = b?.status === 'cancelled' || b?.status === 'rejected' || ride?.status === 'cancelled';
    const isCompleted = b?.status === 'completed' || b?.status === 'finished' || ride?.status === 'completed' || ride?.status === 'finished';
    if (isCancelled) return 3;
    if (isCompleted) return 2;
    if (b?.status === 'accepted') return 0;
    if (b?.status === 'pending') return 1;
    return 4;
  };

  const sortBookings = (list) => [...list].sort((a, b) => bookingPriority(a) - bookingPriority(b));

  // Single-open accordion matching Ride Requests: opening one card collapses all others
  const toggleDetails = (id) => {
    setSelectedBookingId(id);
    setExpandedBookings(prev => (prev[id] ? {} : { [id]: true }));
  };

  const openCancelModal = (b) => {
    setCancelModalBooking(b);
    setSelectedReason(CANCELLATION_REASONS[0]);
    setCustomReason('');
  };

  const confirmCancel = async () => {
    if (!cancelModalBooking) return;
    const finalReason = selectedReason === 'Other Reason' ? (customReason.trim() || 'Other Reason') : selectedReason;
    setCancelling(true);
    try {
      await api.cancelBooking(cancelModalBooking._id, finalReason);
      const rId = cancelModalBooking.rideId?._id || cancelModalBooking.rideId;
      if (rId) DeviceEventEmitter.emit('BOOKING_STATUS_CHANGED', { rideId: rId, status: 'cancelled' });
      setBookings(prev => sortBookings(prev.map(b => b._id === cancelModalBooking._id ? { ...b, status: 'cancelled', cancelReason: finalReason } : b)));
      setCancelModalBooking(null);
    } catch (e) {
      RNAlert.alert('Error', e.message || 'Failed to cancel');
    } finally {
      setCancelling(false);
    }
  };

  const cacheKey = `@cached_my_bookings_${user?._id || user?.userId || 'guest'}`;

  const filterValidBookings = (items) => (Array.isArray(items) ? items : []).filter((b) => {
    if (!b || !b._id || !b.rideId || typeof b.rideId !== 'object' || !b.rideId._id) return false;
    const pText = getAddr(b.pickup || b.rideId.pickup);
    const dText = getAddr(b.drop || b.rideId.drop);
    return pText !== '—' && dText !== '—';
  });

  const loadData = async (isBackground = false) => {
    try {
      if (!isBackground) setError('');
      const data = await api.getMyBookings();
      const rawList = Array.isArray(data) ? data : data?.bookings || [];
      const sorted = sortBookings(filterValidBookings(rawList));
      setBookings(sorted);
      if (sorted.length > 0) {
        const keepSelected = sorted.some(item => item._id === selectedBookingId);
        if (!keepSelected) {
          setSelectedBookingId(sorted[0]._id);
          setExpandedBookings({ [sorted[0]._id]: true });
        }
      }
      AsyncStorage.setItem(cacheKey, JSON.stringify(sorted)).catch(() => {});
      setError('');
    } catch (e) {
      // If we already have cached bookings loaded, do not display full-screen error banner
      if (bookings.length === 0) {
        setError(e.message || 'Failed to load bookings');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (canViewBookings) {
      // Load cached bookings first for instantaneous display
      AsyncStorage.getItem(cacheKey).then(raw => {
        if (raw) {
          try {
            const parsed = sortBookings(filterValidBookings(JSON.parse(raw)));
            if (parsed.length > 0) {
              setBookings(parsed);
              setSelectedBookingId(prev => prev || parsed[0]._id);
              setExpandedBookings(prev => (Object.keys(prev).length > 0 ? prev : { [parsed[0]._id]: true }));
              setLoading(false);
            }
          } catch (_) {}
        }
      }).catch(() => {});
      loadData();
    }
  }, [canViewBookings, cacheKey]);

  useEffect(() => {
    if (!canViewBookings) return undefined;
    const unsubSocket = subscribeToNotifications((event, data) => {
      if (event === 'rideCancelled' || (event === 'booking-response' && data?.status === 'cancelled')) {
        const targetRideId = data?.rideId ? String(data.rideId) : null;
        if (targetRideId) {
          setBookings(prev => sortBookings(prev.map(b => {
            const bRideId = String(b.rideId?._id || b.rideId || '');
            if (bRideId !== targetRideId) return b;
            return {
              ...b,
              status: 'cancelled',
              cancelReason: data?.reason || 'Ride cancelled by provider',
              rideId: typeof b.rideId === 'object' ? { ...b.rideId, status: 'cancelled' } : b.rideId,
            };
          })));
        }
        loadData(true);
        return;
      }
      if (['booking-response', 'booking-cancelled', 'active-trip-changed', 'rideCompleted', 'rideStarted'].includes(event)) {
        loadData(true);
      }
    });
    const subFocus = navigation?.addListener ? navigation.addListener('focus', () => loadData(true)) : () => {};
    const subBooking = DeviceEventEmitter.addListener('BOOKING_STATUS_CHANGED', () => loadData(true));
    const subTrip = DeviceEventEmitter.addListener('ACTIVE_TRIP_UPDATED', () => loadData(true));
    return () => {
      unsubSocket();
      subFocus();
      subBooking.remove();
      subTrip.remove();
    };
  }, [canViewBookings, cacheKey, navigation]);

  if (!canViewBookings) return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <EmptyState icon="🚫" title="Sign In Required" subtitle="Please sign in to view your bookings." action={() => navigation.goBack()} actionLabel="Go Back" />
    </SafeAreaView>
  );

  if (loading) return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ActivityIndicator color={colors.accent} style={{ marginTop: 60 }} />
    </SafeAreaView>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: isDark ? colors.bg : '#F4F7FA' }]} edges={['top']}>
      <TopHeader title="My Bookings" subtitle="Track your rides and bookings" showBack={true} />
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); loadData(); }} tintColor={colors.accent} />}
      >

        <Alert message={error} />

        {bookings.length === 0 ? (
          <EmptyState icon="📭" title="No bookings yet" subtitle="Search for a ride and book a seat to get started." action={() => navigation.navigate('SearchRides')} actionLabel="Find a Ride →" />
        ) : (
          <>
            <Text style={styles.sectionLabel}>YOUR BOOKED RIDES</Text>
            <View style={{ gap: 10, marginBottom: spacing.md }}>
              {(showAllBookings ? bookings : bookings.slice(0, 3)).map(b => {
                const ride = b.rideId && typeof b.rideId === 'object' ? b.rideId : null;
                const rideIdStr = ride?._id || (typeof b.rideId === 'string' ? b.rideId : '');
                const isCompleted = b.status === 'completed' || b.status === 'finished' || ride?.status === 'completed' || ride?.status === 'finished';
                const isCancelled = b.status === 'cancelled' || b.status === 'rejected' || ride?.status === 'cancelled';
                const canCancel   = ['pending', 'accepted'].includes(b.status) && !isCancelled && !isCompleted;
                const isSelected  = selectedBookingId === b._id;
                const isExpanded  = Boolean(expandedBookings[b._id]);
                const provider    = ride?.providerId;
                const vType       = ride?.vehicleType || 'car';
                const seatCount   = b.seatsBooked || b.seats || 1;
                const effectiveStatus = isCancelled ? (b.status === 'rejected' ? 'rejected' : 'cancelled') : (isCompleted ? 'completed' : b.status);
                const statusLabel = effectiveStatus;

                return (
                  <View
                    key={b._id}
                    style={[
                      styles.verticalRideCard,
                      {
                        backgroundColor: isDark ? colors.surface : '#ffffff',
                        borderColor: isSelected ? colors.accent : (isDark ? colors.border : '#cbd5e1'),
                      },
                      isSelected && { borderWidth: 1.5 },
                      isCancelled && styles.cardCancelled,
                    ]}
                  >
                    {/* Collapsible Header (Matches Ride Requests display architecture) */}
                    <TouchableOpacity
                      style={styles.verticalRideHeader}
                      onPress={() => toggleDetails(b._id)}
                      activeOpacity={0.7}
                    >
                      <View style={{ flex: 1, marginRight: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Text style={[styles.verticalRideDate, { color: isSelected ? colors.accent : (isDark ? '#F8FAFC' : '#102A43') }]}>
                            {ride ? `${fmtDate(ride.date)} · ${ride.time || '—'}` : `Booking #${b._id.slice(-6).toUpperCase()}`}
                          </Text>
                          <Text style={[styles.statusBadgeText, { color: STATUS_COLOR[effectiveStatus] || colors.text2 }]}>
                            {STATUS_ICON[effectiveStatus] || '•'} {statusLabel}
                          </Text>
                        </View>
                        <Text style={[styles.verticalRideRoute, { color: isDark ? colors.text2 : '#64748b' }]} numberOfLines={1}>
                          {getAddr(b.pickup || ride?.pickup)} → {getAddr(b.drop || ride?.drop)}
                        </Text>
                      </View>
                      <View style={[styles.dropdownToggleBadge, { backgroundColor: isDark ? 'rgba(0, 168, 150,0.12)' : '#fffbeb' }]}>
                        <Text style={[styles.dropdownToggleText, { color: colors.accent }]}>
                          {isExpanded ? '▲ Hide' : '▼ Details'}
                        </Text>
                      </View>
                    </TouchableOpacity>

                    {/* Collapsible Details Dropdown (Matches Ride Requests architecture) */}
                    {isExpanded && (
                      <View style={[styles.verticalRideDetails, { borderTopColor: isDark ? colors.border : '#f1f5f9' }]}>
                        {/* Vehicle, Plate & Full View Banner */}
                        {ride && (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                            <Text style={{ fontSize: 24 }}>
                              {VEHICLE_ICON[vType] || (vType === 'bike' ? '🏍️' : '🚗')}
                            </Text>
                            <View style={{ flex: 1 }}>
                              <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 15, fontWeight: '800' }}>
                                {ride.vehicleName || 'Campus Ride'}
                              </Text>
                              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '700', marginTop: 1 }}>
                                {ride.vehicleNumber ? `Reg: ${ride.vehicleNumber}` : (provider?.name || 'Verified Campus Ride')}
                              </Text>
                            </View>
                          </View>
                        )}

                        {/* Route Box */}
                        {ride && (
                          <View style={[styles.routeBox, { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', marginBottom: 10 }]}>
                            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
                              <Text style={{ fontSize: 13, marginTop: 2, color: colors.green, fontWeight: '800' }}>📍</Text>
                              <View style={{ flex: 1 }}>
                                <Text style={{ color: isDark ? colors.text3 : '#64748b', fontSize: 10, fontWeight: '700' }}>PICKUP</Text>
                                <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 13, fontWeight: '600' }}>{getAddr(b.pickup || ride.pickup)}</Text>
                              </View>
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                              <Text style={{ fontSize: 13, marginTop: 2, color: colors.red, fontWeight: '800' }}>🏁</Text>
                              <View style={{ flex: 1 }}>
                                <Text style={{ color: isDark ? colors.text3 : '#64748b', fontSize: 10, fontWeight: '700' }}>DROP</Text>
                                <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 13, fontWeight: '600' }}>{getAddr(b.drop || ride.drop)}</Text>
                              </View>
                            </View>
                          </View>
                        )}

                        {/* Metadata Pills */}
                        {ride && (
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            <View style={[styles.metaChip, { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', borderColor: isDark ? colors.border : '#cbd5e1' }]}>
                              <Text style={[styles.metaChipText, { color: isDark ? '#F8FAFC' : '#102A43' }]}>🗓 {fmtDate(ride.date)}</Text>
                            </View>
                            <View style={[styles.metaChip, { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', borderColor: isDark ? colors.border : '#cbd5e1' }]}>
                              <Text style={[styles.metaChipText, { color: isDark ? '#F8FAFC' : '#102A43' }]}>⏰ {ride.time || '—'}</Text>
                            </View>
                            <View style={[styles.metaChip, { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', borderColor: isDark ? colors.border : '#cbd5e1' }]}>
                              <Text style={[styles.metaChipText, { color: colors.accent }]}>💰 ₹{b.fare || ride.costPerSeat || 35}/seat</Text>
                            </View>
                            <View style={[styles.metaChip, { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', borderColor: isDark ? colors.border : '#cbd5e1' }]}>
                              <Text style={[styles.metaChipText, { color: isDark ? '#F8FAFC' : '#102A43' }]}>💺 {seatCount} seat{seatCount > 1 ? 's' : ''}</Text>
                            </View>
                          </View>
                        )}

                        {/* Actions & Status Details */}
                        <View style={{ gap: 8, marginTop: 12 }}>
                          {isCompleted && (
                            <View style={{
                              backgroundColor: isDark ? 'rgba(0, 168, 150, 0.08)' : '#fefce8',
                              borderWidth: 1,
                              borderColor: isDark ? 'rgba(0, 168, 150, 0.25)' : '#fde047',
                              borderRadius: radius.md,
                              padding: 12,
                              alignItems: 'center'
                            }}>
                              <Text style={{ color: isDark ? colors.accent : '#b45309', fontSize: 13, fontWeight: '800' }}>🏁 Ride Completed</Text>
                              <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 11, textAlign: 'center', marginTop: 2 }}>
                                This trip has ended. Thank you for commuting with HOGO!
                              </Text>
                            </View>
                          )}
                          {b.status === 'pending' && (
                            <Alert message="⏳ Booking request submitted. Ride starts once provider accepts." />
                          )}
                          {rideIdStr && !isCancelled && !isCompleted && (
                            <Btn
                              label="View Ride Details"
                              onPress={() => navigation.navigate('RideDetail', { rideId: rideIdStr })}
                              variant="outline"
                              style={{ borderColor: isDark ? colors.border : '#cbd5e1' }}
                              textStyle={{ color: isDark ? '#F8FAFC' : '#102A43', fontWeight: '700' }}
                            />
                          )}
                          {canCancel && (
                            <Btn label="✕ Cancel Booking" onPress={() => openCancelModal(b)} variant="danger" />
                          )}
                          {isCancelled && (
                            <Alert message={`Ride cancelled${ride?.cancelReason ? `. Reason: ${ride.cancelReason}` : ''}`} />
                          )}
                          {b.status === 'rejected' && (
                            <Alert message="Booking rejected. Try searching for another ride." />
                          )}
                        </View>
                      </View>
                    )}
                  </View>
                );
              })}

              {bookings.length > 3 && (
                <TouchableOpacity
                  onPress={() => setShowAllBookings(prev => !prev)}
                  activeOpacity={0.75}
                  style={{
                    alignItems: 'center',
                    paddingVertical: 10,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: isDark ? colors.border : '#cbd5e1',
                    backgroundColor: isDark ? colors.surface2 : '#F4F7FA',
                  }}
                >
                  <Text style={{ color: colors.accent, fontSize: 12.5, fontWeight: '800' }}>
                    {showAllBookings ? '▲ Show Fewer Bookings' : `▼ See More (${bookings.length - 3} older bookings)`}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </>
        )}
      </ScrollView>

      {/* ── Scrollable Cancellation Reason Modal ── */}
      <CancelReasonModal
        visible={!!cancelModalBooking}
        title="Reason for Cancellation"
        confirmLabel="Confirm Cancel"
        loading={cancelling}
        onClose={() => { if (!cancelling) setCancelModalBooking(null); }}
        onConfirm={async (finalReason) => {
          if (!cancelModalBooking) return;
          setCancelling(true);
          try {
            const rid = cancelModalBooking.rideId?._id || cancelModalBooking.rideId;
            await api.cancelBooking(cancelModalBooking._id, finalReason);
            if (rid) {
              DeviceEventEmitter.emit('BOOKING_STATUS_CHANGED', { rideId: rid, status: 'cancelled' });
            }
            setCancelModalBooking(null);
            loadData(true);
            RNAlert.alert('Cancelled', 'Your booking has been cancelled cleanly.');
          } catch (e) {
            RNAlert.alert('Error', e.message || 'Could not cancel booking');
          } finally {
            setCancelling(false);
          }
        }}
      />

      {/* Floating HOGO AI Assistant Button */}
      <FloatingChatBot />
    </SafeAreaView>
  );
}

function MetaItem({ isDark, label, value, accent }) {
  return (
    <View style={{ width: '48%', marginBottom: 10 }}>
      <Text style={[styles.metaLabel, { color: isDark ? colors.text3 : '#64748b' }]}>{label}</Text>
      <Text style={[styles.metaValue, { color: isDark ? colors.text2 : '#1e293b' }, accent && { color: colors.accent }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: spacing.md, paddingBottom: 48 },
  title:  { color: colors.text, fontSize: 24, fontWeight: '800', marginBottom: 4 },
  subtitle: { color: colors.text2, fontSize: 13, marginBottom: spacing.md },
  card: {
    backgroundColor: colors.surface, borderRadius: radius.xl,
    borderWidth: 1, borderColor: colors.border, padding: spacing.md, marginBottom: 14,
  },
  sectionLabel: { color: colors.text3, fontSize: 11, fontWeight: '700', letterSpacing: 1, marginBottom: 8, marginTop: 4 },
  verticalRideCard: {
    borderRadius: radius.xl,
    borderWidth: 1,
    overflow: 'hidden',
  },
  verticalRideHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
  },
  verticalRideDate: {
    fontSize: 14,
    fontWeight: '800',
  },
  verticalRideRoute: {
    fontSize: 12,
    marginTop: 2,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    textTransform: 'capitalize',
  },
  dropdownToggleBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.md,
  },
  dropdownToggleText: {
    fontSize: 11,
    fontWeight: '800',
  },
  verticalRideDetails: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  viewDetailBadge: {
    backgroundColor: colors.accentDim,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.accent + '66',
  },
  viewDetailText: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  routeBox: {
    backgroundColor: colors.surface2,
    borderRadius: radius.lg,
    padding: 10,
    gap: 6,
  },
  metaChip: {
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.full,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  metaChipText: {
    color: colors.text2,
    fontSize: 11,
    fontWeight: '600',
  },
  cardCancelled: { opacity: 0.65 },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  bookingId: { color: colors.text, fontSize: 14, fontWeight: '700' },
  statusText: { fontSize: 13, fontWeight: '700', textTransform: 'capitalize' },
  route: { marginBottom: 12 },
  routeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 3 },
  routeLineDot: { width: 2, height: 12, backgroundColor: colors.border, marginLeft: 6 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  routeText: { flex: 1, color: colors.text, fontSize: 13 },
  metaGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12 },
  metaLabel: { color: colors.text3, fontSize: 10, fontWeight: '700', letterSpacing: 0.5, marginBottom: 3 },
  metaValue: { color: colors.text2, fontSize: 13, fontWeight: '600' },
  providerCard: {
    backgroundColor: 'rgba(0, 168, 150,0.07)', borderRadius: radius.lg,
    borderWidth: 1, borderColor: 'rgba(0, 168, 150,0.2)', padding: 12, marginTop: 4,
  },
  providerLabel: { color: colors.accent, fontSize: 10, fontWeight: '800', letterSpacing: 0.8, marginBottom: 8 },
  providerHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 8,
  },
  avatarMini: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.accentDim,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.accent,
  },
  avatarMiniText: { color: colors.accent, fontSize: 14, fontWeight: '800' },
  providerNameText: { color: colors.text, fontSize: 14, fontWeight: '700' },
  vehicleNameBadge: { color: colors.accent, fontSize: 12, fontWeight: '700', marginTop: 1 },
  plateBadge: {
    backgroundColor: '#000',
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  plateBadgeText: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 1,
  },
  providerMetaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.08)',
    paddingTop: 6,
  },
  providerMetaText: {
    color: colors.text2,
    fontSize: 12,
  },
  farePayBox: {
    backgroundColor: 'rgba(0, 168, 150, 0.1)',
    borderWidth: 1.5,
    borderColor: '#007F73',
    borderRadius: radius.lg,
    padding: 14,
    marginTop: 10,
    marginBottom: 2,
  },
  farePayTag: {
    color: '#007F73',
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  farePaySub: {
    color: colors.text2,
    fontSize: 11,
    marginTop: 2,
  },
  farePayAmount: {
    color: '#007F73',
    fontSize: 20,
    fontWeight: '900',
  },
  farePayDetail: {
    color: colors.text3,
    fontSize: 10,
    fontWeight: '700',
    marginTop: 1,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    borderRadius: radius.xl,
    padding: 20,
    borderWidth: 1,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 4,
  },
  modalSubtitle: {
    fontSize: 12,
    marginBottom: 10,
  },
  reasonOption: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: 8,
  },
  radioCircle: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  radioDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
    backgroundColor: colors.accent,
  },
  reasonText: {
    fontSize: 13,
    flex: 1,
  },
  customReasonInput: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 10,
    fontSize: 13,
    marginTop: 6,
    marginBottom: 4,
  },
  modalBtnCancel: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: radius.lg,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBtnConfirm: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: radius.lg,
    backgroundColor: colors.red,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
