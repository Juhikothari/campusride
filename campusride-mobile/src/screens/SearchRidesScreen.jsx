import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity,
  StyleSheet, Alert as RNAlert, ActivityIndicator,
  KeyboardAvoidingView, Platform, RefreshControl,
  DeviceEventEmitter,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import TopHeader from '../components/TopHeader';
import LocationSearch from '../components/LocationSearch';
import RideCard from '../components/RideCard';
import BookingPointsModal from '../components/BookingPointsModal';
import FloatingChatBot from '../components/FloatingChatBot';
import CancelReasonModal from '../components/CancelReasonModal';
import { Btn, Alert, TogglePill, EmptyState, Input } from '../components/UI';
import { colors, spacing, radius } from '../theme';
import * as api from '../services/api';
import { calculateRideFare, haversineDistanceKm } from '../utils/pricing';
import { TimePickerModal } from '../components/TimePickerModal';


function haversineKm(lat1, lng1, lat2, lng2) {
  if (!Number.isFinite(lat1) || !Number.isFinite(lng1) || !Number.isFinite(lat2) || !Number.isFinite(lng2)) return 0;
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDisplayTime(timeStr) {
  if (!timeStr || !timeStr.includes(':')) return 'Select Time';
  const parts = timeStr.split(':');
  let h = parseInt(parts[0], 10);
  const m = String(parts[1] || '00').padStart(2, '0');
  const period = h >= 12 ? 'PM' : 'AM';
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  return `${String(h).padStart(2, '0')}:${m} ${period}`;
}

const VEHICLE_FILTERS = [
  { value: 'bike', label: 'Bike', icon: '🏍️', desc: 'Fast & economical for 1 buddy' },
  { value: 'car',  label: 'Car',  icon: '🚗', desc: 'Comfortable everyday campus ride' },
  { value: 'suv',  label: 'SUV',  icon: '🚙', desc: 'Spacious & smooth ride' },
  { value: 'xuv',  label: 'XUV',  icon: '🛻', desc: 'Premium & group friendly' },
];

const matchesVehicleType = (rideType, selectedFilter) => {
  if (!selectedFilter) return true;
  const rt = (rideType || '').toLowerCase();
  const sf = (selectedFilter || '').toLowerCase();
  if (sf === 'motorcycle' || sf === 'bike' || sf === 'scooter') {
    return rt === 'bike' || rt === 'motorcycle' || rt === 'scooter' || rt === 'two-wheeler';
  }
  if (sf === 'car' || sf === 'sedan' || sf === 'hatchback') {
    return rt === 'car' || rt === 'sedan' || rt === 'hatchback';
  }
  if (sf === 'suv') {
    return rt === 'suv';
  }
  if (sf === 'xuv') {
    return rt === 'xuv';
  }
  return rt === sf;
};

const matchesWomenFilter = (ride, isFilterActive) => {
  if (!isFilterActive) return true;
  if (ride.womenOnly) return true;
  const pGender = (ride.providerId?.gender || ride.provider?.gender || '').toLowerCase();
  return pGender === 'female';
};

// Auto-mask helpers: numeric input auto-formatted to DD-MM-YYYY and HH:MM
function getFormattedDMY(d = new Date()) {
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}-${month}-${year}`;
}

function formatDateInput(text) {
  const digits = text.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}-${digits.slice(2)}`;
  return `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4, 8)}`;
}

function toIsoDate(dmy) {
  if (!dmy) return '';
  if (/^\d{2}-\d{2}-\d{4}$/.test(dmy)) {
    const [d, m, y] = dmy.split('-');
    return `${y}-${m}-${d}`;
  }
  return dmy;
}

function formatTimeInput(text) {
  const digits = text.replace(/\D/g, '').slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}:${digits.slice(2, 4)}`;
}

export default function SearchRidesScreen({ navigation }) {
  const { user, refreshUser, profileHydrated } = useAuth();
  const { isDark } = useTheme();
  const isSeeker  = user?.role === 'seeker' || user?.role === 'both';
  const isFemale  = user?.gender === 'female';

  const [pickup,     setPickup]     = useState({ label: '', lat: '', lng: '' });
  const [drop,       setDrop]       = useState({ label: '', lat: '', lng: '' });
  const [schedMode,  setSchedMode]  = useState('now');
  const [date,       setDate]       = useState('');
  const [time,       setTime]       = useState('');
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [womenOnly,  setWomenOnly]  = useState(false);
  const [vehicle,    setVehicle]    = useState('car');
  const [rides,      setRides]      = useState([]);
  const [loading,    setLoading]    = useState(false);
  const [geoLoading, setGeoLoading] = useState('');
  const [searched,   setSearched]   = useState(false);
  const [error,      setError]      = useState('');
  const [bookingMap, setBookingMap] = useState({});
  const [showHistoryDropdown, setShowHistoryDropdown] = useState(false);
  const [expandedHistoryIndex, setExpandedHistoryIndex] = useState(null);

  // Background refresh user profile on mount to ensure verified KYC state is loaded
  useEffect(() => {
    refreshUser?.().catch(() => {});
  }, [refreshUser]);

  // Active in-progress ride state
  const [activeRide,   setActiveRide]   = useState(null);
  const [postedProviderRide, setPostedProviderRide] = useState(null);
  const [activeSeekerBooking, setActiveSeekerBooking] = useState(null);
  const postedAlertShownRef = useRef(false);

  // Route preview state
  const [routeInfo,    setRouteInfo]    = useState(null);
  const [routeLoading, setRouteLoading] = useState(false);

  // Check for any ongoing live ride / posted provider ride whenever screen gains focus
  useFocusEffect(
    useCallback(() => {
      let mounted = true;
      const checkActiveRide = async () => {
        try {
          const [bookingsRes, ridesRes] = await Promise.allSettled([
            api.getMyBookings(),
            api.getMyRides(),
          ]);
          if (!mounted) return;
          const bList = bookingsRes.status === 'fulfilled' ? (Array.isArray(bookingsRes.value) ? bookingsRes.value : bookingsRes.value?.bookings || []) : [];
          const rList = ridesRes.status === 'fulfilled' ? (Array.isArray(ridesRes.value) ? ridesRes.value : ridesRes.value?.rides || []) : [];

          const activeB = bList.find(b =>
            ['pending', 'accepted'].includes(b.status) &&
            b.rideId && !['completed', 'cancelled'].includes(b.rideId?.status)
          );
          const activeR = rList.find(r => r.status === 'in-progress' || r.status === 'active');
          setActiveRide(activeR || (activeB?.status === 'accepted' ? activeB?.rideId : null) || null);
          setPostedProviderRide(activeR || null);
          setActiveSeekerBooking(activeB || null);
          if (activeR && !postedAlertShownRef.current) {
            postedAlertShownRef.current = true;
            RNAlert.alert(
              'Cannot Book Ride',
              'You have already posted an active ride, so you cannot book a ride right now.',
              [
                { text: 'View Posted Ride', onPress: () => navigation.navigate('ProviderBookings') },
                { text: 'OK' },
              ]
            );
          }

          const bMap = {};
          bList.forEach(b => {
            const rId = b.rideId?._id || b.rideId;
            if (rId && (b.status === 'pending' || b.status === 'accepted')) {
              bMap[rId] = { status: b.status, bookingId: b._id };
            }
          });
          setBookingMap(bMap);
        } catch {}
      };
      checkActiveRide();
      return () => { mounted = false; };
    }, [navigation])
  );

    useEffect(() => {
    const sub = DeviceEventEmitter.addListener('BOOKING_STATUS_CHANGED', ({ rideId, status }) => {
      if (!rideId) return;
      setBookingMap(prev => {
        const next = { ...prev };
        if (status === 'cancelled' || status === 'rejected') {
          delete next[rideId];
        } else {
          next[rideId] = { status };
        }
        return next;
      });
    });
    return () => sub.remove();
  }, []);

  if (!isSeeker) return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <EmptyState icon="🚫" title="Access Denied" subtitle="Only seekers can search for rides." action={() => navigation.goBack()} actionLabel="Go Back" />
    </SafeAreaView>
  );

  const geoLocate = async (field) => {
    setGeoLoading(field);
    setError('');
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') { setError('Location permission denied'); return; }
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const { latitude: lat, longitude: lng } = loc.coords;
      const res = await api.reverseGeocode(lat, lng).catch(() => null);
      const label = res?.display_name || res?.label || 'Current Location';
      if (field === 'pickup') setPickup({ label, lat: lat.toString(), lng: lng.toString() });
      else                    setDrop  ({ label, lat: lat.toString(), lng: lng.toString() });
    } catch {
      setError('Could not detect location. Enter manually.');
    } finally {
      setGeoLoading('');
    }
  };

  const calculateRoute = async () => {
    if (!pickup.lat || !pickup.lng || !drop.lat || !drop.lng) {
      setError('Enter both pickup and drop locations to preview your route.');
      return;
    }
    setRouteLoading(true);
    setError('');
    try {
      const routeData = await api.getOptimalRoute(pickup.lat, pickup.lng, drop.lat, drop.lng);
      setRouteInfo(routeData);
    } catch (e) {
      setError('Could not calculate route. Please check coordinates.');
    } finally {
      setRouteLoading(false);
    }
  };

  const COLLEGE_COORDS = {
    rnsit: { lat: '12.9004', lng: '77.5186', name: 'RNSIT Campus, RR Nagar' },
    rvce: { lat: '12.9237', lng: '77.4987', name: 'RVCE Campus, Mysore Road' },
    bmsce: { lat: '12.9416', lng: '77.5654', name: 'BMSCE Campus, Basavanagudi' },
    msrit: { lat: '13.0305', lng: '77.5649', name: 'MSRIT Campus, Mathikere' },
    pesu: { lat: '12.9345', lng: '77.5345', name: 'PES University, Ring Road' },
    pes: { lat: '12.9345', lng: '77.5345', name: 'PES University, Ring Road' },
    sjce: { lat: '12.3160', lng: '76.6135', name: 'SJCE Campus, Mysuru' },
    nie: { lat: '12.2828', lng: '76.6415', name: 'NIE Campus, Mysuru' },
    dsce: { lat: '12.9080', lng: '77.5668', name: 'DSCE Campus, Kumaraswamy Layout' },
    jssate: { lat: '12.9038', lng: '77.5029', name: 'JSSATE Campus, Uttarahalli' },
  };

  const isLocCollege = (locLabel) => {
    if (!locLabel) return false;
    const str = locLabel.toLowerCase();
    const cStr = (user?.college || '').toLowerCase().trim();
    return (cStr && str.includes(cStr)) || str.includes('campus') || str.includes('college');
  };

  const fillCollegeLocation = async (field) => {
    if (!user?.college) return;
    const rawCollege = user.college.toLowerCase().trim();
    const preset = COLLEGE_COORDS[rawCollege] || {
      lat: '12.9004',
      lng: '77.5186',
      name: `${user.college.toUpperCase()} Campus Main Gate`
    };
    const collegeLabel = `${user.college.toUpperCase()} Campus — ${preset.name || 'Main Gate'}`;
    
    if (field === 'pickup') {
      setPickup({ label: collegeLabel, lat: preset.lat, lng: preset.lng });
      // If drop was already college, remove it so both are not college
      setDrop(prev => isLocCollege(prev.label) ? { label: '', lat: '', lng: '' } : prev);
    } else {
      setDrop({ label: collegeLabel, lat: preset.lat, lng: preset.lng });
      // If pickup was already college, remove it so both are not college
      setPickup(prev => isLocCollege(prev.label) ? { label: '', lat: '', lng: '' } : prev);
    }

    try {
      const res = await api.searchLocation(`${user.college} Bangalore`);
      if (Array.isArray(res) && res.length > 0 && res[0].lat && res[0].lng) {
        const enriched = `${user.college.toUpperCase()} Campus — ${res[0].display_name || preset.name}`;
        if (field === 'pickup') {
          setPickup({ label: enriched, lat: res[0].lat.toString(), lng: res[0].lng.toString() });
          setDrop(prev => isLocCollege(prev.label) ? { label: '', lat: '', lng: '' } : prev);
        } else {
          setDrop({ label: enriched, lat: res[0].lat.toString(), lng: res[0].lng.toString() });
          setPickup(prev => isLocCollege(prev.label) ? { label: '', lat: '', lng: '' } : prev);
        }
      }
    } catch {}
  };

  // Search history state (strictly isolated per user account)
  const userUid = user?._id || user?.id || user?.email || user?.phone;
  const historyKey = userUid ? `cr_user_search_history_${userUid}` : null;
  const [searchHistory, setSearchHistory] = useState([]);

  // Load search history from AsyncStorage (strictly per-user account only)
  useEffect(() => {
    (async () => {
      if (!historyKey) {
        setSearchHistory([]);
        return;
      }
      try {
        const raw = await AsyncStorage.getItem(historyKey);
        if (raw) {
          const list = JSON.parse(raw);
          if (Array.isArray(list)) {
            setSearchHistory(list.slice(0, 6));
            return;
          }
        }
        setSearchHistory([]);
      } catch {
        setSearchHistory([]);
      }
    })();
  }, [historyKey]);

  const saveSearchHistoryItem = async (p, d) => {
    if (!p?.label && !d?.label) return;
    if (!historyKey) return;
    try {
      const newItem = {
        pickup: p,
        drop: d,
        timestamp: Date.now(),
      };
      setSearchHistory(prev => {
        const filtered = prev.filter(item =>
          !(item.pickup?.label === p.label && item.drop?.label === d.label)
        );
        const updated = [newItem, ...filtered].slice(0, 6);
        AsyncStorage.setItem(historyKey, JSON.stringify(updated)).catch(() => {});
        return updated;
      });
    } catch {}
  };

  const applyHistorySearch = (item) => {
    if (item.pickup) setPickup(item.pickup);
    if (item.drop) setDrop(item.drop);
    setShowHistoryDropdown(false);
    setExpandedHistoryIndex(null);
    setRides([]);
    setSearched(false);
    setError('');
  };

  const hasPickup = Boolean(pickup.label?.trim() || pickup.lat);
  const hasDrop = Boolean(drop.label?.trim() || drop.lat);
  const hasBothLocations = hasPickup && hasDrop;
  const isIdentical = hasBothLocations && (
    (Boolean(pickup.label && drop.label && pickup.label.trim().toLowerCase() === drop.label.trim().toLowerCase())) ||
    (Boolean(pickup.lat && drop.lat && haversineDistanceKm(pickup.lat, pickup.lng, drop.lat, drop.lng) * 1000 < 50))
  );

  const doSearch = useCallback(async () => {
    if (postedProviderRide) {
      RNAlert.alert(
        'Cannot Book Ride',
        'You have already posted an active ride, so you cannot book a ride right now.',
        [
          { text: 'View Posted Ride', onPress: () => navigation.navigate('ProviderBookings') },
          { text: 'OK' },
        ]
      );
      setError('You have already posted an active ride, so you cannot book a ride right now.');
      return;
    }
    if (!hasPickup) {
      setError('Please select your pickup location to find available rides.');
      setRides([]);
      return;
    }
    if (!hasDrop) {
      setError('Please select your drop location to find available rides.');
      setRides([]);
      return;
    }
    if (isIdentical) {
      setError('Pickup and drop locations cannot be identical.');
      setRides([]);
      return;
    }

    let activeUser = user;
    let currentKyc = activeUser?.kycStatus;
    if (currentKyc !== 'approved' || !activeUser?.college) {
      try {
        if (currentKyc !== 'approved') {
          const kycRes = await api.getKycStatus().catch(() => null);
          if (kycRes?.kycStatus) currentKyc = kycRes.kycStatus;
        }
        if ((!activeUser?.college || currentKyc !== 'approved') && refreshUser) {
          const refreshed = await refreshUser().catch(() => null);
          if (refreshed) {
            activeUser = refreshed;
            if (refreshed.kycStatus) currentKyc = refreshed.kycStatus;
          }
        }
      } catch {}
    }

    if (currentKyc !== 'approved') {
      setError('Your KYC documents must be approved by campus admin before you can search and book rides.');
      return;
    }

    // Mandatory college check: at least ONE location must be their college
    const collegeStr = (activeUser?.college || '').trim().toLowerCase();
    const pText = (pickup.label || '').toLowerCase();
    const dText = (drop.label || '').toLowerCase();
    const hasCollege = (collegeStr && (pText.includes(collegeStr) || dText.includes(collegeStr))) ||
      pText.includes('campus') || pText.includes('college') ||
      dText.includes('campus') || dText.includes('college') ||
      pText.includes('gate') || dText.includes('gate');

    if (!hasCollege) {
      setError(`Campus safety policy: Exactly one location (either pickup or drop-off) must be your college campus (${activeUser?.college || 'campus'}).`);
      return;
    }

    // Check if both pickup and drop are college
    const pIsCollege = isLocCollege(pickup.label);
    const dIsCollege = isLocCollege(drop.label);
    if (pIsCollege && dIsCollege) {
      setError('Campus safety policy: Pickup and drop-off cannot both be campus. A ride must connect your college with an off-campus location.');
      return;
    }

    setError('');
    setLoading(true);
    setSearched(true);
    if (pickup.lat && drop.lat) {
      saveSearchHistoryItem(pickup, drop);
    }
    try {
      const now = new Date();
      const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const nowTimeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

      const params = {
        ...(pickup.lat && { lat: pickup.lat, lng: pickup.lng, maxDistance: 5000 }),
        ...(drop.lat && { dropLat: drop.lat, dropLng: drop.lng }),
        ...(pickup.label && { pickupText: pickup.label }),
        ...(drop.label && { dropText: drop.label }),
        ...(schedMode === 'now' && { isNow: 'true', date: todayStr, time: nowTimeStr }),
        ...(schedMode === 'later' && date && { date: toIsoDate(date) }),
        ...(schedMode === 'later' && time && { time }),
        ...(womenOnly && { womenOnly: true }),
        ...(vehicle && { vehicleType: vehicle }),
      };
      let results = await api.searchRides(params);
      if (vehicle) results = (results || []).filter(r => matchesVehicleType(r.vehicleType, vehicle));
      if (womenOnly) results = (results || []).filter(r => matchesWomenFilter(r, true));
      if (!isFemale) results = (results || []).filter(r => !r.womenOnly);

      // College Isolation: do not show rides from other colleges unless first 3 letters match
      if (activeUser?.college) {
        const myColl = activeUser.college.trim().toLowerCase();
        const myPrefix = myColl.replace(/[^a-z0-9]/g, '').slice(0, 3);
        results = (results || []).filter(r => {
          const rColl = (r.college || r.providerId?.college || '').trim().toLowerCase();
          if (!rColl) return false;
          if (rColl.includes(myColl) || myColl.includes(rColl)) return true;
          const rPrefix = rColl.replace(/[^a-z0-9]/g, '').slice(0, 3);
          return myPrefix.length >= 3 && myPrefix === rPrefix;
        });
      }

      setRides(results || []);
    } catch (e) {
      setError(e.message || 'Search failed');
      setRides([]);
    } finally {
      setLoading(false);
    }
  }, [pickup, drop, schedMode, date, time, womenOnly, vehicle, isFemale]);

  const startBook = (ride) => {
    if (!ride) return;
    if (postedProviderRide) {
      RNAlert.alert(
        'Cannot Book Ride',
        'You have already posted an active ride, so you cannot book another ride right now.',
        [
          { text: 'View Posted Ride', onPress: () => navigation.navigate('ProviderBookings') },
          { text: 'OK' },
        ]
      );
      return;
    }
    const existingBookingRideId = activeSeekerBooking?.rideId?._id || activeSeekerBooking?.rideId;
    if (activeSeekerBooking && String(existingBookingRideId) !== String(ride._id)) {
      RNAlert.alert(
        'One Active Ride Only',
        'You already have an active or pending booking. Complete or cancel it before booking another ride.',
        [
          { text: 'My Bookings', onPress: () => navigation.navigate('MyBookings') },
          { text: 'OK' },
        ]
      );
      return;
    }
    const rideId = ride._id;
    const distCalc = (pickup.lat && drop.lat) ? haversineDistanceKm(pickup.lat, pickup.lng, drop.lat, drop.lng) : 3;
    const fare = calculateRideFare(distCalc, ride.vehicleType || 'car');
    
    // Use seeker's customized pickup and drop location entered in search
    const seekerP = {
      address: pickup.label || (typeof ride.pickup === 'string' ? ride.pickup : (ride.pickup?.address || 'Pickup point')),
      lat: pickup.lat || ride.pickup?.coordinates?.[1] || ride.pickup?.lat,
      lng: pickup.lng || ride.pickup?.coordinates?.[0] || ride.pickup?.lng,
    };
    const seekerD = {
      address: drop.label || (typeof ride.drop === 'string' ? ride.drop : (ride.drop?.address || 'Destination point')),
      lat: drop.lat || ride.drop?.coordinates?.[1] || ride.drop?.lat,
      lng: drop.lng || ride.drop?.coordinates?.[0] || ride.drop?.lng,
    };

    RNAlert.alert(
      'Confirm Booking Request',
      `🚗 Vehicle: ${(ride.vehicleType || 'Car').toUpperCase()}\n💰 Calculated Fare: ₹${fare} / seat\n\n📍 Pickup: ${seekerP.address}\n🏁 Destination: ${seekerD.address}\n\nSend ride request to provider?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: `Request Ride (₹${fare})`,
          onPress: async () => {
            setBookingMap(m => ({ ...m, [rideId]: { loading: true } }));
            try {
              const res = await api.bookRide(rideId, 1, seekerP, seekerD, fare);
              setBookingMap(m => ({ ...m, [rideId]: { status: 'pending', bookingId: res?.booking?._id || res?._id || null } }));
              RNAlert.alert('Request Sent', 'Your ride request has been sent to the provider. You will be notified once they accept!');
            } catch (e) {
              setBookingMap(m => ({ ...m, [rideId]: { error: e.message } }));
              RNAlert.alert('Booking Error', e.message || 'Failed to send ride request');
            }
          }
        }
      ]
    );
  };

  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancellingBooking, setCancellingBooking] = useState(false);

  const handleCancelBookedRide = (rideId, bookingId) => {
    setCancelTarget({ rideId, bookingId });
  };

  const confirmCancelBookedRide = async (finalReason) => {
    if (!cancelTarget) return;
    const { rideId, bookingId } = cancelTarget;
    setCancellingBooking(true);
    try {
      let bId = bookingId;
      if (!bId) {
        const list = await api.getMyBookings().catch(() => []);
        const arr = Array.isArray(list) ? list : list?.bookings || [];
        const found = arr.find(b => String(b.rideId?._id || b.rideId) === String(rideId) && ['pending', 'accepted'].includes(b.status));
        bId = found?._id;
      }
      if (!bId) throw new Error('Could not find booking to cancel.');
      await api.cancelBooking(bId, finalReason);
      DeviceEventEmitter.emit('BOOKING_STATUS_CHANGED', { rideId, status: 'cancelled' });
      setBookingMap(prev => {
        const next = { ...prev };
        delete next[rideId];
        return next;
      });
      setCancelTarget(null);
      RNAlert.alert('Cancelled', 'Your booking has been cancelled.');
    } catch (err) {
      RNAlert.alert('Cancel Error', err?.message || 'Could not cancel booking.');
    } finally {
      setCancellingBooking(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: isDark ? colors.bg : '#F4F7FA' }]} edges={['top']}>
      <TopHeader title="Find a Ride" subtitle="Find verified campus rides & buddies" showBack={true} />

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 88 : 0}
      >
        {/* Pinned Location Inputs: Always visible when scrolling or typing */}
        <View style={[styles.pinnedSearchHeader, { backgroundColor: isDark ? colors.bg : '#F4F7FA', borderBottomColor: isDark ? colors.border : '#e2e8f0' }]}>
          <Text style={[styles.sectionTitle, { marginTop: spacing.xs, color: isDark ? colors.text3 : '#64748b' }]}>FIND A RIDE</Text>

          {/* Pickup */}
          <LocationSearch
            label="Pickup Location"
            value={pickup.label}
            coordinates={pickup.lat && pickup.lng ? { lat: pickup.lat, lng: pickup.lng } : null}
            onChange={(label, lat, lng) => {
              const newLabel = label || '';
              const nextLat = lat ? lat.toString() : '';
              const nextLng = lng ? lng.toString() : '';
              setPickup({ label: newLabel, lat: nextLat, lng: nextLng });
              // Reset stale ride search results whenever pickup changes or clears
              setRides([]);
              setSearched(false);
              setError('');
              if (isLocCollege(newLabel) && isLocCollege(drop.label)) {
                setDrop({ label: '', lat: '', lng: '' });
              }
            }}
            placeholder="Where are you starting from?"
          />

          {/* Drop */}
          <LocationSearch
            label="Drop Location"
            value={drop.label}
            coordinates={drop.lat && drop.lng ? { lat: drop.lat, lng: drop.lng } : null}
            onChange={(label, lat, lng) => {
              const newLabel = label || '';
              const nextLat = lat ? lat.toString() : '';
              const nextLng = lng ? lng.toString() : '';
              setDrop({ label: newLabel, lat: nextLat, lng: nextLng });
              // Reset stale ride search results whenever drop changes or clears
              setRides([]);
              setSearched(false);
              setError('');
              if (isLocCollege(newLabel) && isLocCollege(pickup.label)) {
                setPickup({ label: '', lat: '', lng: '' });
              }
            }}
            placeholder="Where do you want to go?"
          />

          {/* Mandatory drop location hint */}
          {hasPickup && !hasDrop && (
            <View style={{
              marginTop: 6,
              marginBottom: 4,
              backgroundColor: isDark ? 'rgba(0, 168, 150, 0.12)' : '#E0F7F4',
              paddingVertical: 6,
              paddingHorizontal: 10,
              borderRadius: radius.sm,
              borderWidth: 1,
              borderColor: colors.accent,
            }}>
              <Text style={{ color: colors.accent, fontSize: 11.5, fontWeight: '700' }}>
                📍 Please select your drop location to find available rides.
              </Text>
            </View>
          )}

          {/* Identical location validation alert */}
          {isIdentical && (
            <View style={{
              marginTop: 6,
              marginBottom: 4,
              backgroundColor: isDark ? 'rgba(239, 68, 68, 0.12)' : '#fee2e2',
              paddingVertical: 6,
              paddingHorizontal: 10,
              borderRadius: radius.sm,
              borderWidth: 1,
              borderColor: '#ef4444',
            }}>
              <Text style={{ color: '#ef4444', fontSize: 11.5, fontWeight: '700' }}>
                ⚠️ Pickup and drop locations cannot be identical.
              </Text>
            </View>
          )}
        </View>

        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: 280 }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={true}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={doSearch}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          }
        >

        {/* Quick Campus Shortcuts */}
        {Boolean(user?.college) && (
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 4, marginBottom: 12 }}>
            <TouchableOpacity
              style={[styles.campusChip, { backgroundColor: isDark ? '#1B3047' : '#ffffff', borderColor: isDark ? '#26344d' : '#cbd5e1' }]}
              onPress={() => fillCollegeLocation('pickup')}
              activeOpacity={0.7}
            >
              <Text style={[styles.campusChipText, { color: isDark ? '#F8FAFC' : '#102A43' }]}>🏫 Start at {(user?.college || 'Campus').split(' ')[0]}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.campusChip, { backgroundColor: isDark ? '#1B3047' : '#ffffff', borderColor: isDark ? '#26344d' : '#cbd5e1' }]}
              onPress={() => fillCollegeLocation('drop')}
              activeOpacity={0.7}
            >
              <Text style={[styles.campusChipText, { color: isDark ? '#F8FAFC' : '#102A43' }]}>🏫 Drop at {(user?.college || 'Campus').split(' ')[0]}</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* ── Recent Search History: Vertical with dropdown details ── */}
        {searchHistory.length > 0 && (
          <View style={styles.historySection}>
            <TouchableOpacity
              onPress={() => setShowHistoryDropdown(prev => !prev)}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 }}
              activeOpacity={0.7}
            >
              <Text style={[styles.historyLabel, { color: isDark ? colors.text2 : '#475569', marginBottom: 0 }]}>
                🕒 RECENT SEARCHES ({searchHistory.length})
              </Text>
              <View style={{
                backgroundColor: isDark ? 'rgba(0, 168, 150,0.15)' : '#E0F7F4',
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderRadius: radius.full,
                borderWidth: 0.8,
                borderColor: colors.accent,
              }}>
                <Text style={{ fontSize: 11, fontWeight: '800', color: colors.accent }}>
                  {showHistoryDropdown ? '▲ Hide' : '▼ View History'}
                </Text>
              </View>
            </TouchableOpacity>

            {showHistoryDropdown && (
              <View style={{ gap: 8, marginTop: 8, marginBottom: 12 }}>
                {searchHistory.map((item, i) => {
                  const pName = (item.pickup?.label || 'Pickup').trim();
                  const dName = (item.drop?.label || 'Drop').trim();
                  const isExpanded = expandedHistoryIndex === i;
                  return (
                    <View
                      key={i}
                      style={{
                        backgroundColor: isDark ? '#1B3047' : '#ffffff',
                        borderColor: isDark ? '#26344d' : '#cbd5e1',
                        borderWidth: 1,
                        borderRadius: radius.md,
                        padding: 10,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <TouchableOpacity
                        style={{ flex: 1, marginRight: 8 }}
                        onPress={() => applyHistorySearch(item)}
                        activeOpacity={0.75}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
                          <Text style={{ color: colors.green, fontSize: 13, fontWeight: '900', marginTop: 1 }}>📍</Text>
                          <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 12.5, fontWeight: '600', flex: 1 }} numberOfLines={isExpanded ? undefined : 1}>
                            {pName}
                          </Text>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 4 }}>
                          <Text style={{ color: '#ff6b6b', fontSize: 13, fontWeight: '900', marginTop: 1 }}>🏁</Text>
                          <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 12.5, fontWeight: '600', flex: 1 }} numberOfLines={isExpanded ? undefined : 1}>
                            {dName}
                          </Text>
                        </View>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => setExpandedHistoryIndex(prev => prev === i ? null : i)}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          backgroundColor: isDark ? '#0f1523' : '#f1f5f9',
                          borderRadius: radius.sm,
                        }}
                      >
                        <Text style={{ color: colors.accent, fontSize: 10.5, fontWeight: '700' }}>
                          {isExpanded ? '▲' : '▼ Details'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        )}

        {/* Women-only Toggle (Above Ride Now) */}
        {isFemale && (
          <TouchableOpacity
            onPress={() => setWomenOnly(w => !w)}
            style={[
              styles.womenToggle,
              {
                backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : '#ffffff',
                borderColor: isDark ? 'rgba(255,255,255,0.1)' : '#cbd5e1',
                marginTop: spacing.xs,
                marginBottom: spacing.md,
              },
              womenOnly && styles.womenToggleActive
            ]}
          >
            <Text style={{ fontSize: 16 }}>{womenOnly ? '🔒' : '♀'}</Text>
            <Text style={[styles.womenToggleText, { color: isDark ? colors.text2 : '#475569' }, womenOnly && { color: colors.pink }]}>Women-only rides</Text>
            {womenOnly && (
              <View style={{ backgroundColor: colors.pink, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 }}>
                <Text style={{ color: '#fff', fontSize: 10, fontWeight: '700' }}>ON</Text>
              </View>
            )}
          </TouchableOpacity>
        )}

        {/* Schedule */}
        <View style={{ marginTop: spacing.xs, marginBottom: spacing.sm }}>
          <Text style={[styles.filterLabel, { color: isDark ? colors.text2 : '#475569' }]}>When do you need a ride?</Text>
          <TogglePill
            options={[{ value: 'now', label: '🚗 Ride Now' }, { value: 'later', label: '🗓 Schedule' }]}
            value={schedMode}
            onChange={setSchedMode}
          />
        </View>

        {schedMode === 'later' && (
          <View style={[styles.scheduleBox, { backgroundColor: isDark ? '#142536' : '#FFFFFF', borderColor: isDark ? '#223A54' : '#e2e8f0' }]}>
            <Text style={[styles.scheduleTitle, { color: isDark ? colors.text2 : '#475569' }]}>🗓 SELECT DATE & TIME</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
              <TouchableOpacity
                style={[
                  styles.dateChip,
                  { backgroundColor: isDark ? '#1B3047' : '#f1f5f9', borderColor: isDark ? '#26344d' : '#cbd5e1' },
                  (!date || date === getFormattedDMY(new Date())) && styles.dateChipActive
                ]}
                onPress={() => setDate(getFormattedDMY(new Date()))}
              >
                <Text style={[
                  styles.dateChipText,
                  { color: isDark ? '#8b96b0' : '#475569' },
                  (!date || date === getFormattedDMY(new Date())) && styles.dateChipTextActive
                ]}>Today</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.dateChip,
                  { backgroundColor: isDark ? '#1B3047' : '#f1f5f9', borderColor: isDark ? '#26344d' : '#cbd5e1' },
                  date === getFormattedDMY(new Date(Date.now() + 86400000)) && styles.dateChipActive
                ]}
                onPress={() => setDate(getFormattedDMY(new Date(Date.now() + 86400000)))}
              >
                <Text style={[
                  styles.dateChipText,
                  { color: isDark ? '#8b96b0' : '#475569' },
                  date === getFormattedDMY(new Date(Date.now() + 86400000)) && styles.dateChipTextActive
                ]}>Tomorrow</Text>
              </TouchableOpacity>
            </View>

            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Input
                label="Date (DD-MM-YYYY)"
                value={date}
                onChangeText={(val) => setDate(formatDateInput(val))}
                placeholder="DD-MM-YYYY"
                keyboardType="numeric"
                maxLength={10}
                containerStyle={{ flex: 1 }}
              />
              <View style={{ flex: 1, marginBottom: 12 }}>
                <Text style={{ color: colors.text2, fontSize: 12, fontWeight: '700', marginBottom: 6, textTransform: 'uppercase' }}>TIME *</Text>
                <TouchableOpacity
                  style={[
                    styles.timeSelectBtn,
                    {
                      backgroundColor: isDark ? '#1B3047' : '#ffffff',
                      borderColor: isDark ? '#26344d' : '#cbd5e1',
                    }
                  ]}
                  onPress={() => setShowTimePicker(true)}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.timeSelectBtnText, { color: isDark ? '#F8FAFC' : '#102A43' }]}>{formatDisplayTime(time)}</Text>
                  <Text style={{ fontSize: 14 }}>🕒 ▼</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        )}

        {/* Vertical Vehicle Selection — Prices shown once pickup and drop locations are entered */}
        {(() => {
          const sDist = (pickup.lat && drop.lat) ? haversineDistanceKm(pickup.lat, pickup.lng, drop.lat, drop.lng) : null;
          const showPrices = Boolean(sDist && sDist > 0);
          return (
            <>
              <Text style={[styles.filterLabel, { color: isDark ? colors.text2 : '#475569', marginTop: spacing.md }]}>
                {showPrices ? 'SELECT DESIRED VEHICLE & FARE' : 'SELECT DESIRED VEHICLE'}
              </Text>
              <View style={{ gap: 8, marginBottom: spacing.md }}>
                {VEHICLE_FILTERS.map(v => {
                  const isSelected = vehicle === v.value;
                  const vPrice = showPrices ? calculateRideFare(sDist, v.value) : null;
                  return (
                    <TouchableOpacity
                      key={v.value}
                      onPress={() => setVehicle(v.value)}
                      activeOpacity={0.75}
                      style={[
                        styles.vehicleVerticalCard,
                        {
                          backgroundColor: isSelected
                            ? (isDark ? 'rgba(0, 168, 150, 0.12)' : '#fffbeb')
                            : (isDark ? '#1B3047' : '#ffffff'),
                          borderColor: isSelected
                            ? colors.accent
                            : (isDark ? 'rgba(255,255,255,0.08)' : '#cbd5e1'),
                          borderWidth: isSelected ? 2 : 1,
                        }
                      ]}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                        <Text style={{ fontSize: 26 }}>{v.icon}</Text>
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text style={{
                              fontSize: 15,
                              fontWeight: '800',
                              color: isSelected ? colors.accent : (isDark ? '#F8FAFC' : '#102A43'),
                            }}>
                              {v.label}
                            </Text>
                            {isSelected && (
                              <View style={{ backgroundColor: colors.accent, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1.5 }}>
                                <Text style={{ color: '#000', fontSize: 9.5, fontWeight: '900' }}>SELECTED</Text>
                              </View>
                            )}
                          </View>
                          <Text style={{ color: isDark ? colors.text3 : '#64748b', fontSize: 11, marginTop: 1 }}>
                            {v.desc || ''}
                          </Text>
                        </View>
                      </View>

                      {showPrices ? (
                        <View style={{ alignItems: 'flex-end', minWidth: 65 }}>
                          <Text style={{
                            fontSize: 18,
                            fontWeight: '900',
                            color: isSelected ? colors.accent : (isDark ? '#27C7B5' : '#059669'),
                          }}>
                            ₹{vPrice}
                          </Text>
                          <Text style={{ fontSize: 10, color: isDark ? colors.text3 : '#94a3b8' }}>
                            ~{sDist} km
                          </Text>
                        </View>
                      ) : (
                        <View style={{
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 22,
                          height: 22,
                          borderRadius: 11,
                          borderWidth: 1.5,
                          borderColor: isSelected ? colors.accent : (isDark ? '#334155' : '#cbd5e1'),
                          backgroundColor: isSelected ? colors.accent : 'transparent',
                        }}>
                          {isSelected && <Text style={{ fontSize: 11, color: '#000', fontWeight: '900' }}>✓</Text>}
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </>
          );
        })()}

        <Alert message={error} />

        <Btn
          label="🔍 Find a Ride"
          onPress={doSearch}
          loading={loading}
          disabled={!hasBothLocations || isIdentical}
          style={{ marginTop: 8, opacity: (!hasBothLocations || isIdentical) ? 0.55 : 1 }}
        />

        {/* Results */}
        <View style={{ marginTop: spacing.lg }}>
          {loading ? (
            <View style={{ padding: 30, alignItems: 'center' }}>
              <ActivityIndicator color={colors.accent} />
              <Text style={{ color: colors.text3, fontSize: 12, marginTop: 8 }}>Searching rides along your route within 5km…</Text>
            </View>
          ) : !searched ? null : rides.length === 0 ? (
            <View style={[
              styles.noRidesCard,
              {
                backgroundColor: isDark ? '#1B3047' : '#ffffff',
                borderColor: isDark ? '#26344d' : '#cbd5e1',
              }
            ]}>
              <Text style={{ fontSize: 40, textAlign: 'center', marginBottom: 12 }}>🚗</Text>
              <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 16, fontWeight: '700', textAlign: 'center', marginBottom: 6 }}>No rides along your route</Text>
              <Text style={{ color: isDark ? '#8b96b0' : '#475569', fontSize: 13, textAlign: 'center', marginBottom: 14 }}>
                No providers are currently offering rides within 5km of your route. You can post a ride request in the campus Community or check back shortly.
              </Text>

              <Btn label="💬 Post in Community" onPress={() => navigation.navigate('Community')} variant="outline" />
            </View>
          ) : (
            <View>
              <Text style={[styles.resultsHeader, { color: isDark ? '#F8FAFC' : '#102A43' }]}>
                {rides.length} match{rides.length !== 1 ? 'es' : ''} found (within 5km of your route)
              </Text>
              {rides.map(ride => {
                const bm = bookingMap[ride._id];
                return (
                  <View key={ride._id}>
                    <RideCard
                      ride={ride}
                      seekerPickup={pickup}
                      seekerDrop={drop}
                      onView={id => navigation.navigate('RideDetail', {
                        rideId: id,
                        seekerPickup: (pickup?.lat && pickup?.lng) ? {
                          address: pickup.label || '',
                          label: pickup.label || '',
                          lat: Number(pickup.lat),
                          lng: Number(pickup.lng),
                          coordinates: [Number(pickup.lng), Number(pickup.lat)],
                        } : null,
                        seekerDrop: (drop?.lat && drop?.lng) ? {
                          address: drop.label || '',
                          label: drop.label || '',
                          lat: Number(drop.lat),
                          lng: Number(drop.lng),
                          coordinates: [Number(drop.lng), Number(drop.lat)],
                        } : null,
                      })}
                      onBook={bm?.status ? null : () => startBook(ride)}
                      bookingStatus={bm?.status}
                    />
                    {bm?.error  && <Alert message={bm.error} />}
                    {bm?.status === 'pending' && <Alert message="Booking request sent! Waiting for provider to accept." type="success" />}
                    {(bm?.status === 'pending' || bm?.status === 'accepted') && (
                      <Btn
                        label="✕ Cancel Booking"
                        onPress={() => handleCancelBookedRide(ride._id, bm.bookingId)}
                        variant="danger"
                        style={{ marginTop: 6, marginBottom: 10 }}
                      />
                    )}
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>
      </KeyboardAvoidingView>

      {/* Time Picker Modal */}
      <TimePickerModal
        visible={showTimePicker}
        value={time}
        onConfirm={(t) => setTime(t)}
        onClose={() => setShowTimePicker(false)}
      />

      <CancelReasonModal
        visible={Boolean(cancelTarget)}
        title="Cancel Booking"
        loading={cancellingBooking}
        onClose={() => setCancelTarget(null)}
        onConfirm={confirmCancelBookedRide}
      />

      {/* Floating HOGO AI Assistant Button */}
      <FloatingChatBot />


    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:      { flex: 1, backgroundColor: colors.bg },
  pinnedSearchHeader: {
    paddingHorizontal: spacing.md,
    paddingTop: 4,
    paddingBottom: 2,
    borderBottomWidth: 1,
    zIndex: 99,
    elevation: 3,
  },
  scroll:    { padding: spacing.md, paddingBottom: 48 },
  timeSelectBtn: {
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  timeSelectBtnText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  scheduleBox: {
    backgroundColor: colors.surface,
    padding: 14,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    marginTop: spacing.sm,
    marginBottom: spacing.md,
  },
  scheduleTitle: {
    color: colors.accent,
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 10,
  },
  formatHint: {
    color: colors.text3,
    fontSize: 11,
    marginTop: 4,
    marginBottom: 8,
  },
  quickTimePill: {
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.full,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  quickTimePillActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentDim,
  },
  quickTimePillText: {
    color: colors.text2,
    fontSize: 11,
    fontWeight: '600',
  },
  quickTimePillTextActive: {
    color: colors.accent,
    fontWeight: '700',
  },
  filterLabel: { color: colors.text2, fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 },
  locRow:    { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  historySection: {
    marginBottom: spacing.xs,
  },
  historyLabel: {
    color: colors.text3,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 6,
    textTransform: 'uppercase',
  },
  historyChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.full,
    paddingHorizontal: 12,
    paddingVertical: 6,
    maxWidth: 220,
  },
  historyCard: {
    backgroundColor: colors.surface2,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingVertical: 7,
    paddingHorizontal: 10,
    minWidth: 140,
    maxWidth: 200,
    justifyContent: 'center',
  },
  historyBulletRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  historyBulletText: {
    color: colors.text,
    fontSize: 11.5,
    fontWeight: '700',
    flex: 1,
  },
  historyText: {
    color: colors.text2,
    fontSize: 11.5,
    fontWeight: '600',
  },
  dateChip: {
    backgroundColor: colors.surface2,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dateChipActive: { borderColor: colors.accent, backgroundColor: colors.accentDim },
  dateChipText: { color: colors.text2, fontSize: 12, fontWeight: '600' },
  dateChipTextActive: { color: colors.accent, fontWeight: '700' },
  vehicleChip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.1)', borderRadius: radius.md,
    paddingHorizontal: 12, paddingVertical: 8,
  },
  vehicleChipActive:     { backgroundColor: 'rgba(0, 168, 150,0.2)', borderColor: colors.accent },
  vehicleChipText:       { color: colors.text2, fontSize: 13, fontWeight: '600' },
  vehicleChipTextActive: { color: colors.accent },
  vehicleVerticalCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radius.md,
  },
  womenToggle: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.1)', borderRadius: radius.md,
    padding: 10, marginBottom: spacing.sm,
  },
  womenToggleActive:  { borderColor: colors.pink, backgroundColor: 'rgba(233,30,140,0.1)' },
  womenToggleText:    { color: colors.text2, fontSize: 13, fontWeight: '600', flex: 1 },
  resultsHeader:      { color: colors.text, fontSize: 17, fontWeight: '700', marginBottom: spacing.md },
  preSearchCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.xl,
    alignItems: 'center',
    marginVertical: spacing.sm,
  },
  preSearchTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 6,
  },
  preSearchSub: {
    color: colors.text2,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 300,
  },
  noRidesCard: {
    backgroundColor: colors.surface2, borderRadius: radius.lg,
    borderWidth: 1, borderColor: colors.border, padding: spacing.lg,
  },
  activeRideBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.accentDim,
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: radius.lg,
    padding: 12,
    marginBottom: spacing.md,
    gap: 10,
  },
  activeDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.green,
  },
  activeRideTitle: { color: colors.accent, fontSize: 14, fontWeight: '800' },
  activeRideSub: { color: colors.text2, fontSize: 11, marginTop: 2 },
  trackBtnPill: {
    backgroundColor: colors.accent,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.full,
  },
  trackBtnText: { color: '#000', fontSize: 11, fontWeight: '800' },

  quickFeaturesSection: {
    marginBottom: spacing.md,
  },
  sectionTitle: {
    color: colors.text3,
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 1,
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  quickGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  quickCard: {
    flex: 1,
    minWidth: '47%',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: 12,
  },
  quickIconWrap: {
    width: 38,
    height: 38,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  quickCardTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  quickCardSub: {
    color: colors.text3,
    fontSize: 11,
    marginTop: 2,
  },
  campusChip: {
    flex: 1,
    backgroundColor: 'rgba(0, 229, 255, 0.08)',
    borderColor: 'rgba(0, 229, 255, 0.3)',
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: 8,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  campusChipText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '700',
  },
});
