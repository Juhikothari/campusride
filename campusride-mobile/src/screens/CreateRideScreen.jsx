import React, { useState, useEffect } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity,
  StyleSheet, KeyboardAvoidingView, Platform, Modal,
  ActivityIndicator, Alert as RNAlert, DeviceEventEmitter,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import TopHeader from '../components/TopHeader';
import LocationSearch from '../components/LocationSearch';
import FloatingChatBot from '../components/FloatingChatBot';
import { Input, Btn, Alert, EmptyState, TogglePill } from '../components/UI';
import { colors, spacing, radius } from '../theme';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../services/api';
import { TimePickerModal } from '../components/TimePickerModal';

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

const VEHICLES = [
  { value: 'motorcycle', label: '🏍 Bike', capacity: 1 },
  { value: 'car',        label: '🚗 Car',  capacity: 3 },
  { value: 'suv',        label: '🚙 SUV',  capacity: 4 },
  { value: 'xuv',        label: '🛻 XUV',  capacity: 6 },
];

// Base fares & per km rates as configured
const baseFares = {
  motorcycle: 15, // Bike base fare
  bike:       15,
  scooter:    15,
  car:        20, // Car base fare
  suv:        22, // SUV base fare
  xuv:        25, // XUV base fare
};

const perKmRates = {
  motorcycle: 5,   // Bikes: ₹5 per km
  bike:       5,
  scooter:    5,
  car:        7,   // Cars: ₹7 per km
  suv:        8.5, // SUVs: ₹8.5 per km
  xuv:        10,  // XUVs: ₹10 per km
};

function calcCost(distKm, vehicleType) {
  if (!distKm || distKm <= 0) return 0;
  const vt = (vehicleType || 'car').toLowerCase();
  const is2W = vt.includes('bike') || vt.includes('motorcycle') || vt.includes('scooter');
  const base = baseFares[vt] !== undefined ? baseFares[vt] : (is2W ? 15 : (vt === 'xuv' ? 25 : (vt === 'suv' ? 22 : 20)));
  const perKm = perKmRates[vt] !== undefined ? perKmRates[vt] : (is2W ? 5 : (vt === 'xuv' ? 10 : (vt === 'suv' ? 8.5 : 7)));
  const d = Math.min(distKm, 50);
  // Within 1 km it should be base fare; above that it should be base fare + per km price
  if (d <= 1.0) {
    return base;
  }
  return Math.round(base + (d * perKm));
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return parseFloat((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
}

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
  if (!dmy) return new Date().toISOString().split('T')[0];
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

export default function CreateRideScreen({ navigation }) {
  const { user, refreshUser, profileHydrated } = useAuth();
  const { isDark } = useTheme();
  const isProvider = user?.role === 'provider' || user?.role === 'both';

  const [pickupFrom,    setPickupFrom]    = useState('college'); // 'college' | 'home'
  const [pickup,        setPickup]        = useState({ label: '', lat: '', lng: '' });
  const [drop,          setDrop]          = useState({ label: '', lat: '', lng: '' });
  const [vehicleType,   setVehicleType]   = useState('car');
  const [vehicleName,   setVehicleName]   = useState('');
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [userVehicles,  setUserVehicles]  = useState([]);
  const [selectedVIdx,  setSelectedVIdx]  = useState(0);

  // Missing vehicle modal
  const [showVehicleModal, setShowVehicleModal] = useState(false);
  const [modalVName,       setModalVName]       = useState('');
  const [modalVNum,        setModalVNum]        = useState('');
  const [modalSaving,      setModalSaving]      = useState(false);

  const nowInit = new Date();
  const initDate = getFormattedDMY(nowInit);
  const initTime = `${String(nowInit.getHours()).padStart(2, '0')}:${String(nowInit.getMinutes()).padStart(2, '0')}`;

  const [cost,        setCost]        = useState('0');
  const [date,        setDate]        = useState(initDate);
  const [time,        setTime]        = useState(initTime);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [womenOnly,   setWomenOnly]   = useState(false);
  const [schedMode,   setSchedMode]   = useState('now');
  const [showHistoryDropdown, setShowHistoryDropdown] = useState(false);
  const [expandedHistoryIndex, setExpandedHistoryIndex] = useState(null);
  const [hasActiveRide, setHasActiveRide] = useState(false);
  const [activeRide, setActiveRide] = useState(null);
  const [cancellingActiveRide, setCancellingActiveRide] = useState(false);
  const [hasActiveSeekerBooking, setHasActiveSeekerBooking] = useState(false);
  const [loading,     setLoading]     = useState(false);
  const [success,     setSuccess]     = useState(null);
  const [error,       setError]       = useState('');
  const [distKm,          setDistKm]          = useState(0);
  const [loadingVehicles, setLoadingVehicles] = useState(true);
  const [inlineVNum,      setInlineVNum]      = useState('');
  const [inlineVName,     setInlineVName]     = useState('');
  const [inlineVType,     setInlineVType]     = useState('car');
  const [savingInlineV,   setSavingInlineV]   = useState(false);

  // Load user vehicles strictly scoped to this authenticated user
  useEffect(() => {
    if (!isProvider) return;
    let mounted = true;
    const uId = user?._id || user?.id || user?.userId || user?.phone;
    const userVehicleKey = uId ? `@user_vehicles_${uId}` : null;

    Promise.allSettled([
      userVehicleKey ? AsyncStorage.getItem(userVehicleKey).catch(() => null) : Promise.resolve(null),
      api.getUserVehicles(),
      api.getProfile(),
      api.getKycStatus(),
    ]).then(([localRes, vRes, pRes, kycRes]) => {
      if (!mounted) return;
      // Clean up legacy shared unscoped key if present
      AsyncStorage.removeItem('@user_registered_vehicles_list').catch(() => {});

      const localListStr = localRes.status === 'fulfilled' && localRes.value ? localRes.value : null;
      let localList = [];
      try {
        if (localListStr) localList = JSON.parse(localListStr);
      } catch {}

      const vList = vRes.status === 'fulfilled' && Array.isArray(vRes.value) ? vRes.value : [];
      const pData = pRes.status === 'fulfilled' ? pRes.value : null;
      const kData = kycRes.status === 'fulfilled' ? kycRes.value : null;

      const combined = [];

      // 1. Vehicles registered on server for this user (authoritative)
      if (Array.isArray(vList) && vList.length > 0) {
        vList.forEach(v => {
          if (v?.vehicleNumber && !combined.some(c => c.vehicleNumber.toLowerCase() === v.vehicleNumber.toLowerCase())) {
            combined.push(v);
          }
        });
      } else if (pData?.vehicles && Array.isArray(pData.vehicles) && pData.vehicles.length > 0) {
        pData.vehicles.forEach(v => {
          if (v?.vehicleNumber && !combined.some(c => c.vehicleNumber.toLowerCase() === v.vehicleNumber.toLowerCase())) {
            combined.push(v);
          }
        });
      } else if (Array.isArray(localList) && localList.length > 0) {
        // Fallback to user-scoped local list only if server returned empty
        localList.forEach(v => {
          if (v?.vehicleNumber && !combined.some(c => c.vehicleNumber.toLowerCase() === v.vehicleNumber.toLowerCase())) {
            combined.push(v);
          }
        });
      }

      // 2. Fallback to KYC document vehicle if user has no other registered vehicles
      if (combined.length === 0) {
        const kycVNum = pData?.kycDocuments?.vehicleNumber || kData?.documents?.vehicleNumber || user?.kycDocuments?.vehicleNumber;
        const kycVName = pData?.kycDocuments?.vehicleName || kData?.documents?.vehicleName || user?.kycDocuments?.vehicleName;
        const kycVType = pData?.kycDocuments?.vehicleType || kData?.documents?.vehicleType || user?.kycDocuments?.vehicleType;
        if (kycVNum) {
          combined.push({
            vehicleNumber: kycVNum,
            vehicleName: kycVName || 'My Vehicle',
            vehicleType: kycVType || 'car',
            status: 'approved',
          });
        }
      }

      setUserVehicles(combined);
      if (combined.length > 0) {
        setSelectedVIdx(0);
        setVehicleName(combined[0].vehicleName || 'Vehicle');
        setVehicleNumber(combined[0].vehicleNumber || '');
        if (combined[0].vehicleType) setVehicleType(combined[0].vehicleType);
        if (userVehicleKey) AsyncStorage.setItem(userVehicleKey, JSON.stringify(combined)).catch(() => {});
      }
    }).catch(() => {})
      .finally(() => { if (mounted) setLoadingVehicles(false); });

    return () => { mounted = false; };
  }, [isProvider, user]);

  // Check if provider already has 1 active ride OR an active seeker booking in progress
  useEffect(() => {
    if (!isProvider) return;
    let mounted = true;
    Promise.allSettled([api.getMyRides(), api.getMyBookings()]).then(([rRes, bRes]) => {
      if (!mounted) return;
      const list = rRes.status === 'fulfilled'
        ? (Array.isArray(rRes.value) ? rRes.value : rRes.value?.rides || [])
        : [];
      const active = list.find(r => r.status === 'active' || r.status === 'in-progress');
      if (active) {
        setHasActiveRide(true);
        setActiveRide(active);
      } else {
        setHasActiveRide(false);
        setActiveRide(null);
      }

      const bList = bRes.status === 'fulfilled'
        ? (Array.isArray(bRes.value) ? bRes.value : bRes.value?.bookings || [])
        : [];
      const activeSeeker = bList.some(
        (b) => (b.status === 'pending' || b.status === 'accepted') &&
               (b.rideId?.status === 'active' || b.rideId?.status === 'in-progress')
      );
      setHasActiveSeekerBooking(activeSeeker);
    }).catch(() => {});
    return () => { mounted = false; };
  }, [isProvider]);

  const hasRegisteredVehicle = Boolean(
    (userVehicles.length > 0 && userVehicles[0].vehicleNumber) ||
    vehicleNumber ||
    user?.kycDocuments?.vehicleNumber ||
    user?.vehicleNumber
  );

  const selectedVehicleObj = userVehicles[selectedVIdx] || userVehicles[0] || null;
  const isApproved = Boolean(
    selectedVehicleObj?.status === 'approved' ||
    user?.kycStatus === 'approved' ||
    user?.kycDocuments?.vehicleStatus === 'approved'
  );
  const isVehiclePending = Boolean(
    !isApproved && (
      (selectedVehicleObj && (selectedVehicleObj.status === 'pending' || selectedVehicleObj.status === 'in_review')) ||
      (!selectedVehicleObj && (user?.kycDocuments?.vehicleStatus === 'pending' || user?.kycStatus === 'pending'))
    )
  );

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

  const getCollegeLocation = (cName) => {
    const raw = (cName || user?.college || 'college').toLowerCase().trim();
    const preset = COLLEGE_COORDS[raw] || {
      lat: '12.9004',
      lng: '77.5186',
      name: `${(user?.college || 'College').toUpperCase()} Campus Main Gate`
    };
    return {
      label: `${(user?.college || 'College').toUpperCase()} Campus — ${preset.name || 'Main Gate'}`,
      lat: preset.lat,
      lng: preset.lng,
    };
  };

  // Commute history state
  const [searchHistory, setSearchHistory] = useState([]);

  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem('cr_search_history');
        if (raw) {
          const list = JSON.parse(raw);
          if (Array.isArray(list)) setSearchHistory(list.slice(0, 6));
        }
      } catch {}
    })();
  }, []);

  const saveSearchHistoryItem = async (p, d) => {
    if (!p?.label && !d?.label) return;
    try {
      const newItem = { pickup: p, drop: d, timestamp: Date.now() };
      setSearchHistory(prev => {
        const filtered = prev.filter(item =>
          !(item.pickup?.label === p.label && item.drop?.label === d.label)
        );
        const updated = [newItem, ...filtered].slice(0, 6);
        AsyncStorage.setItem('cr_search_history', JSON.stringify(updated)).catch(() => {});
        return updated;
      });
    } catch {}
  };

  const applyHistoryItem = (item) => {
    if (item.pickup) setPickup(item.pickup);
    if (item.drop) setDrop(item.drop);
    setShowHistoryDropdown(false);
    setExpandedHistoryIndex(null);
  };

  const isLocCollege = (locLabel) => {
    if (!locLabel) return false;
    const str = locLabel.toLowerCase();
    const cStr = (user?.college || '').toLowerCase().trim();
    return (cStr && str.includes(cStr)) || str.includes('campus') || str.includes('college');
  };

  const handleSelectPickupCollege = () => {
    if (!user?.college) return;
    const colLoc = getCollegeLocation(user.college);
    setPickupFrom('college');
    setPickup(colLoc);
    // If drop was also college, clear it so only 1 location is college
    setDrop(prev => isLocCollege(prev.label) ? { label: '', lat: '', lng: '' } : prev);
  };

  const handleSelectDropCollege = () => {
    if (!user?.college) return;
    const colLoc = getCollegeLocation(user.college);
    setPickupFrom('home');
    setDrop(colLoc);
    // If pickup was also college, clear it so only 1 location is college
    setPickup(prev => isLocCollege(prev.label) ? { label: '', lat: '', lng: '' } : prev);
  };

  // Set default college pickup once on initial mount (hydrating user if started from minimal cache)
  useEffect(() => {
    if (!user?.college && !profileHydrated && typeof refreshUser === 'function') {
      refreshUser().catch(() => {});
      return;
    }
    if (user?.college && !pickup.label && !drop.label) {
      handleSelectPickupCollege();
    }
  }, [user?.college, profileHydrated]);

  // Auto-calculate distance + cost
  useEffect(() => {
    if (!pickup.lat || !pickup.lng || !drop.lat || !drop.lng) { setDistKm(0); return; }
    const d = haversineKm(parseFloat(pickup.lat), parseFloat(pickup.lng), parseFloat(drop.lat), parseFloat(drop.lng));
    setDistKm(d);
    setCost(String(calcCost(d, vehicleType)));
  }, [pickup.lat, pickup.lng, drop.lat, drop.lng, vehicleType]);

  // Set current date & time for "now"
  useEffect(() => {
    const now = new Date();
    setDate(getFormattedDMY(now));
    if (schedMode === 'now') {
      const hh = String(now.getHours()).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      setTime(`${hh}:${mm}`);
    }
  }, [schedMode]);

  if (!isProvider) return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top']}>
      <EmptyState icon="🚫" title="Access Denied" subtitle="Only providers can create rides." action={() => navigation.goBack()} actionLabel="Go Back" />
    </SafeAreaView>
  );

  if (user?.kycStatus !== 'approved') return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top']}>
      <TopHeader title="Need a Ride" subtitle="Campus Verification" showBack={true} />
      <View style={{ flex: 1, padding: 24, justifyContent: 'center', alignItems: 'center' }}>
        <Text style={{ fontSize: 44, marginBottom: 12 }}>🛡️</Text>
        <Text style={{ color: colors.text, fontSize: 18, fontWeight: '800', textAlign: 'center', marginBottom: 8 }}>
          KYC Approval Required
        </Text>
        <Text style={{ color: colors.text2, fontSize: 13, textAlign: 'center', lineHeight: 20, marginBottom: 20 }}>
          Your KYC documents must be verified and approved by your campus administrator before you can offer rides and get buddies.
        </Text>
        <Btn label="Check KYC Status" onPress={() => navigation.navigate('KYC')} style={{ width: '100%', marginBottom: 10 }} />
        <Btn label="Go Back" onPress={() => navigation.goBack()} variant="outline" style={{ width: '100%' }} />
      </View>
    </SafeAreaView>
  );

  const isFemale = user?.gender === 'female';

  const handleSelectVehicle = (v, idx) => {
    setSelectedVIdx(idx);
    setVehicleName(v.vehicleName || '');
    setVehicleNumber(v.vehicleNumber || '');
    if (v.vehicleType) setVehicleType(v.vehicleType);
  };

  const handleSaveModalVehicle = async () => {
    if (!modalVNum.trim() || !modalVName.trim()) {
      setError('Enter both vehicle registration number and name/model.');
      return;
    }
    setModalSaving(true);
    try {
      await api.saveVehicle({
        vehicleNumber: modalVNum.trim().toUpperCase(),
        vehicleName:   modalVName.trim(),
        vehicleType,
      });
      setVehicleNumber(modalVNum.trim().toUpperCase());
      setVehicleName(modalVName.trim());
      setUserVehicles(prev => [
        ...prev,
        { vehicleNumber: modalVNum.trim().toUpperCase(), vehicleName: modalVName.trim(), vehicleType }
      ]);
      setShowVehicleModal(false);
      setModalVNum('');
      setModalVName('');
    } catch (e) {
      setError(e.message || 'Failed to save vehicle details');
    } finally {
      setModalSaving(false);
    }
  };

  const setPresetTime = (offsetMins) => {
    const d = new Date(Date.now() + offsetMins * 60 * 1000);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    setTime(`${hh}:${mm}`);
  };

  const submit = async () => {
    setError('');

    // Check if vehicle details are missing
    if (!vehicleNumber.trim() && userVehicles.length === 0) {
      setShowVehicleModal(true);
      return;
    }

    if (isVehiclePending) {
      setError(`Vehicle ${vehicleNumber || ''} is currently under admin verification (typically within 24 hrs). You cannot offer rides with this vehicle until approved.`);
      return;
    }

    if (!pickup.lat) { setError('Enter or select pickup location'); return; }
    if (!drop.lat)   { setError('Enter drop location');   return; }

    // Mandatory college check: at least ONE location must be their college
    const collegeStr = (user?.college || '').trim().toLowerCase();
    const pText = (pickup.label || '').toLowerCase();
    const dText = (drop.label || '').toLowerCase();
    const hasCollege = pickupFrom === 'college' || 
      (collegeStr && (pText.includes(collegeStr) || dText.includes(collegeStr))) ||
      pText.includes('campus') || pText.includes('college') ||
      dText.includes('campus') || dText.includes('college') ||
      pText.includes('gate') || dText.includes('gate');

    if (!hasCollege) {
      setError(`Campus safety policy: Exactly one location (either pickup or drop-off) must be your college campus (${user?.college || 'campus'}).`);
      return;
    }

    // Ensure both are not college
    const pIsCollege = isLocCollege(pickup.label);
    const dIsCollege = isLocCollege(drop.label);
    if (pIsCollege && dIsCollege) {
      setError('Campus safety policy: Pickup and drop-off cannot both be campus. A ride must connect your college with an off-campus location.');
      return;
    }

    if (hasActiveSeekerBooking) {
      setError('You currently have an active ride as a seeker. Complete or cancel it before offering a ride.');
      return;
    }

    const performCancelExistingRide = async () => {
      if (!activeRide?._id || cancellingActiveRide) return;
      setCancellingActiveRide(true);
      try {
        await api.cancelRide(activeRide._id, 'Cancelled to post a new ride');
        setHasActiveRide(false);
        setActiveRide(null);
        setError('');
        DeviceEventEmitter.emit('ACTIVE_TRIP_UPDATED');
        RNAlert.alert('Ride Cancelled', 'Your previous posted ride has been cancelled. You can now post your new ride.');
      } catch (cancelErr) {
        RNAlert.alert('Cancel Failed', cancelErr?.message || 'Could not cancel existing ride.');
      } finally {
        setCancellingActiveRide(false);
      }
    };

    if (hasActiveRide) {
      const msg = 'You already have 1 active ride posted. Cancel that ride to post another.';
      setError(msg);
      RNAlert.alert(
        'Active Ride Already Posted',
        msg,
        [
          ...(activeRide?._id
            ? [{ text: 'Cancel Existing Ride', style: 'destructive', onPress: performCancelExistingRide }]
            : [{ text: 'View Posted Rides', onPress: () => navigation.navigate('ProviderBookings') }]),
          { text: 'OK', style: 'cancel' },
        ]
      );
      return;
    }

    const nowSubmit = new Date();
    const defaultDate = getFormattedDMY(nowSubmit);
    const defaultTime = `${String(nowSubmit.getHours()).padStart(2, '0')}:${String(nowSubmit.getMinutes()).padStart(2, '0')}`;
    const rideDate = (schedMode === 'now' || !date?.trim()) ? defaultDate : date.trim();
    const rideTime = (schedMode === 'now' || !time?.trim()) ? defaultTime : time.trim();

    const selectedCap = VEHICLES.find(v => v.value === vehicleType)?.capacity || 1;
    const computedCost = calcCost(distKm, vehicleType) || 0;

    setLoading(true);
    try {
      const ride = await api.createRide({
        pickup: {
          type: 'Point',
          coordinates: [parseFloat(pickup.lng), parseFloat(pickup.lat)],
          address: pickup.label,
        },
        drop: {
          type: 'Point',
          coordinates: [parseFloat(drop.lng), parseFloat(drop.lat)],
          address: drop.label,
        },
        date:           toIsoDate(rideDate),
        time:           rideTime,
        schedMode:      schedMode || 'now',
        seatsAvailable: selectedCap,
        costPerSeat:    computedCost,
        vehicleType,
        vehicleName:    vehicleName.trim() || 'Car',
        vehicleNumber:  vehicleNumber.toUpperCase().trim(),
        womenOnly:      isFemale ? womenOnly : false,
        college:        user?.college || '',
      });
      if (pickup.lat && drop.lat) {
        saveSearchHistoryItem(pickup, drop);
      }
      setSuccess(ride);
    } catch (e) {
      const errMsg = e.message || 'Failed to create ride';
      setError(errMsg);
      if (e?.code === 'ACTIVE_RIDE_EXISTS' || /already have (1|an) active/i.test(errMsg)) {
        setHasActiveRide(true);
        RNAlert.alert(
          'Active Ride Already Posted',
          'You already have 1 active ride posted. Cancel that ride to post another.',
          [
            { text: 'View / Cancel Posted Ride', onPress: () => navigation.navigate('ProviderBookings') },
            { text: 'OK', style: 'cancel' },
          ]
        );
      }
    } finally {
      setLoading(false);
    }
  };

  if (success) return (
    <SafeAreaView style={{ flex: 1, backgroundColor: isDark ? colors.bg : '#F4F7FA' }} edges={['top']}>
      <TopHeader title="Ride Posted" subtitle="Offer your ride" showBack={true} />
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg }}>
        <Text style={{ fontSize: 60, marginBottom: 16 }}>🎉</Text>
        <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 24, fontWeight: '800', marginBottom: 8, textAlign: 'center' }}>Ride Posted Successfully!</Text>
        <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 14, textAlign: 'center', marginBottom: 32, lineHeight: 20 }}>
          Your ride is now visible to students from {user?.college || 'your campus'}.
        </Text>
        <Btn label="View Ride Requests" onPress={() => navigation.navigate('ProviderBookings')} style={{ width: '100%', marginBottom: 12 }} />
        <Btn
          label="Back to Home"
          onPress={() => navigation.navigate('Home')}
          variant="outline"
          style={{ width: '100%', borderColor: isDark ? colors.border : '#cbd5e1' }}
          textStyle={{ color: isDark ? '#F8FAFC' : '#102A43', fontWeight: '700' }}
        />
      </View>
    </SafeAreaView>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: isDark ? colors.bg : '#F4F7FA' }]} edges={['top']}>
      <TopHeader title="Need a Ride" subtitle="Offer your ride and split cost" showBack={true} />

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 88 : 20}
      >
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: 280 }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={true}
        >
          <Alert message={error} />

          {/* Pickup & Drop Locations */}
          <LocationSearch
            label="Pickup Location"
            value={pickup.label}
            onChange={(label, lat, lng) => {
              const newLabel = label || '';
              setPickup({ label: newLabel, lat: lat ? lat.toString() : '', lng: lng ? lng.toString() : '' });
              if (isLocCollege(newLabel) && isLocCollege(drop.label)) {
                setDrop({ label: '', lat: '', lng: '' });
              }
            }}
            placeholder={pickupFrom === 'college' ? `${user?.college || 'College'} Campus` : 'Enter Home / Pickup Location'}
          />

          <LocationSearch
            label="Drop Location"
            value={drop.label}
            onChange={(label, lat, lng) => {
              const newLabel = label || '';
              setDrop({ label: newLabel, lat: lat ? lat.toString() : '', lng: lng ? lng.toString() : '' });
              if (isLocCollege(newLabel) && isLocCollege(pickup.label)) {
                setPickup({ label: '', lat: '', lng: '' });
              }
            }}
            placeholder="Where are you going?"
          />

          {/* Quick Campus Shortcuts */}
          {Boolean(user?.college) && (
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 4, marginBottom: 12 }}>
              <TouchableOpacity
                style={[
                styles.campusChip,
                {
                  backgroundColor: isDark ? '#1B3047' : '#ffffff',
                  borderColor: isDark ? '#26344d' : '#cbd5e1',
                }
              ]}
                onPress={handleSelectPickupCollege}
                activeOpacity={0.7}
              >
                <Text style={[styles.campusChipText, { color: isDark ? '#F8FAFC' : '#102A43' }]}>🏫 Start at {(user?.college || 'Campus').split(' ')[0]}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                styles.campusChip,
                {
                  backgroundColor: isDark ? '#1B3047' : '#ffffff',
                  borderColor: isDark ? '#26344d' : '#cbd5e1',
                }
              ]}
                onPress={handleSelectDropCollege}
                activeOpacity={0.7}
              >
                <Text style={[styles.campusChipText, { color: isDark ? '#F8FAFC' : '#102A43' }]}>🏫 Drop at {(user?.college || 'Campus').split(' ')[0]}</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* ── Recent Commute History: Vertical with dropdown details ── */}
          {searchHistory.length > 0 && (
            <View style={styles.historySection}>
              <TouchableOpacity
                onPress={() => setShowHistoryDropdown(prev => !prev)}
                style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 }}
                activeOpacity={0.7}
              >
                <Text style={[styles.historyLabel, { color: isDark ? colors.text2 : '#475569', marginBottom: 0 }]}>
                  🕒 RECENT COMMUTE ROUTES ({searchHistory.length})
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
                          onPress={() => applyHistoryItem(item)}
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

          {/* Active Seeker Booking Block Notice */}
          {hasActiveSeekerBooking && (
            <View style={{
              backgroundColor: 'rgba(201, 54, 54, 0.12)',
              borderWidth: 1,
              borderColor: '#C93636',
              borderRadius: radius.md,
              padding: 12,
              marginBottom: 14,
            }}>
              <Text style={{ color: '#C93636', fontSize: 13, fontWeight: '800' }}>
                🚫 Active Seeker Ride in Progress
              </Text>
              <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 11.5, marginTop: 3, lineHeight: 16 }}>
                You currently have an active ride or booking request as a seeker. Complete or cancel your current ride before posting a ride.
              </Text>
            </View>
          )}

          {/* Active Ride In-Progress Notice */}
          {hasActiveRide && (
            <View style={{
              backgroundColor: 'rgba(201, 54, 54, 0.1)',
              borderWidth: 1,
              borderColor: '#C93636',
              borderRadius: radius.md,
              padding: 12,
              marginBottom: 14,
            }}>
              <Text style={{ color: '#C93636', fontSize: 13, fontWeight: '800' }}>
                ⚠️ Already 1 Active Ride Posted
              </Text>
              <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 11.5, marginTop: 3, lineHeight: 16 }}>
                You already have 1 active ride posted. Cancel that ride to post another.
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                {activeRide?._id && (
                  <TouchableOpacity
                    disabled={cancellingActiveRide}
                    onPress={async () => {
                      setCancellingActiveRide(true);
                      try {
                        await api.cancelRide(activeRide._id, 'Cancelled to post a new ride');
                        setHasActiveRide(false);
                        setActiveRide(null);
                        setError('');
                        DeviceEventEmitter.emit('ACTIVE_TRIP_UPDATED');
                        RNAlert.alert('Ride Cancelled', 'Previous ride cancelled. You can now post another ride.');
                      } catch (cancelErr) {
                        RNAlert.alert('Cancel Failed', cancelErr?.message || 'Could not cancel existing ride.');
                      } finally {
                        setCancellingActiveRide(false);
                      }
                    }}
                    style={{
                      backgroundColor: '#C93636',
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      borderRadius: radius.sm,
                    }}
                  >
                    <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>
                      {cancellingActiveRide ? 'Cancelling...' : '✕ Cancel Existing Ride'}
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  onPress={() => navigation.navigate('ProviderBookings')}
                  style={{
                    backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : '#e2e8f0',
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: radius.sm,
                  }}
                >
                  <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 12, fontWeight: '700' }}>
                    View My Rides →
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* ── WHEN / SCHEDULE ── */}
          <Text style={styles.fieldLabel}>WHEN?</Text>
          <View style={{ marginBottom: spacing.md }}>
            <TogglePill
              options={[{ value: 'now', label: '🚗 Depart Now' }, { value: 'later', label: '🗓 Schedule' }]}
              value={schedMode}
              onChange={setSchedMode}
            />
          </View>

          {schedMode === 'later' && (
            <View style={{ marginTop: spacing.sm, marginBottom: spacing.md }}>
              <Text style={[styles.fieldLabel, { marginTop: 8 }]}>SELECT DATE & TIME</Text>
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
                <TouchableOpacity
                  style={[
                    styles.timeChip,
                    {
                      backgroundColor: isDark ? '#1B3047' : '#f1f5f9',
                      borderColor: isDark ? '#26344d' : '#cbd5e1',
                    },
                    date === getFormattedDMY(new Date()) && styles.timeChipActive
                  ]}
                  onPress={() => setDate(getFormattedDMY(new Date()))}
                >
                  <Text style={[
                    styles.timeChipText,
                    { color: isDark ? '#8b96b0' : '#475569' },
                    date === getFormattedDMY(new Date()) && styles.timeChipTextActive
                  ]}>Today</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.timeChip,
                    {
                      backgroundColor: isDark ? '#1B3047' : '#f1f5f9',
                      borderColor: isDark ? '#26344d' : '#cbd5e1',
                    },
                    date === getFormattedDMY(new Date(Date.now() + 86400000)) && styles.timeChipActive
                  ]}
                  onPress={() => setDate(getFormattedDMY(new Date(Date.now() + 86400000)))}
                >
                  <Text style={[
                    styles.timeChipText,
                    { color: isDark ? '#8b96b0' : '#475569' },
                    date === getFormattedDMY(new Date(Date.now() + 86400000)) && styles.timeChipTextActive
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

          {/* ── VEHICLE STATUS & PROFILE PROMPT (VEHICLE DETAILS HIDDEN AS REQUESTED) ── */}
          {loadingVehicles ? (
            <View style={{ padding: 18, alignItems: 'center' }}>
              <ActivityIndicator color={colors.accent} />
              <Text style={{ color: colors.text3, fontSize: 12, marginTop: 8 }}>Checking vehicle verification…</Text>
            </View>
          ) : !hasRegisteredVehicle ? (
            /* User did not add vehicle during registration -> prompt to go to profile */
            <View style={[
              styles.promptProfileCard,
              {
                backgroundColor: isDark ? '#142536' : '#FFFFFF',
                borderColor: isDark ? '#223A54' : '#cbd5e1',
              }
            ]}>
              <Text style={{ fontSize: 32, textAlign: 'center', marginBottom: 6 }}>🚗</Text>
              <Text style={[styles.promptProfileTitle, { color: isDark ? '#F8FAFC' : '#102A43' }]}>Vehicle & License Required</Text>
              <Text style={[styles.promptProfileSub, { color: isDark ? '#8b96b0' : '#475569' }]}>
                You have not registered your vehicle and driving license yet. Please go to your Profile to add your vehicle details and license before offering rides.
              </Text>
              <TouchableOpacity
                style={styles.goToProfileBtn}
                onPress={() => navigation.navigate('Profile')}
                activeOpacity={0.85}
              >
                <Text style={styles.goToProfileBtnText}>Go to Profile to Add Vehicle & License →</Text>
              </TouchableOpacity>
            </View>
          ) : isVehiclePending ? (
            /* Vehicle awaiting admin review */
            <View style={styles.pendingReviewBanner}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <Text style={{ fontSize: 18 }}>⏳</Text>
                <Text style={{ color: colors.accent, fontSize: 13, fontWeight: '800' }}>
                  Verification in Progress (within 24 hrs)
                </Text>
              </View>
              <Text style={{ color: colors.text2, fontSize: 12, lineHeight: 18 }}>
                Your vehicle details and documents have been submitted and are being reviewed by the campus administrator. You will be able to post rides once approved.
              </Text>
            </View>
          ) : null}

          {/* If provider has multiple vehicles registered, show selector */}
          {userVehicles.length > 1 && (
            <View style={{ marginBottom: spacing.md }}>
              <Text style={styles.sectionHeading}>SELECT VEHICLE FOR THIS RIDE</Text>
              <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                {userVehicles.map((v, idx) => {
                  const isSel = selectedVIdx === idx;
                  return (
                    <TouchableOpacity
                      key={v.vehicleNumber || idx}
                      style={[
                        styles.vehicleSelectChip,
                        {
                          backgroundColor: isDark ? '#1B3047' : '#ffffff',
                          borderColor: isDark ? '#26344d' : '#cbd5e1',
                        },
                        isSel && styles.vehicleSelectChipActive
                      ]}
                      onPress={() => handleSelectVehicle(v, idx)}
                      activeOpacity={0.8}
                    >
                      <Text style={{ fontSize: 16 }}>{v.vehicleType === 'motorcycle' ? '🏍️' : '🚗'}</Text>
                      <View>
                        <Text style={[styles.vehicleSelectName, { color: isDark ? '#F8FAFC' : '#102A43' }, isSel && { color: colors.accent, fontWeight: '800' }]}>
                          {v.vehicleName || 'Vehicle'}
                        </Text>
                        <Text style={[styles.vehicleSelectNum, { color: isDark ? colors.text3 : '#64748b' }]}>{v.vehicleNumber}</Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          {/* Women-only toggle */}
          {isFemale && (
            <TouchableOpacity
              onPress={() => setWomenOnly(w => !w)}
              style={[
                styles.womenToggle,
                {
                  backgroundColor: isDark
                    ? (womenOnly ? 'rgba(233,30,140,0.12)' : colors.surface2)
                    : (womenOnly ? '#fdf2f8' : '#ffffff'),
                  borderColor: womenOnly
                    ? colors.pink
                    : (isDark ? colors.border : '#cbd5e1'),
                }
              ]}
              activeOpacity={0.8}
            >
              <Text style={{ fontSize: 18, color: womenOnly ? colors.pink : (isDark ? colors.text2 : '#64748b') }}>♀</Text>
              <View style={{ flex: 1 }}>
                <Text style={[styles.womenToggleTitle, { color: isDark ? '#F8FAFC' : '#102A43' }, womenOnly && { color: colors.pink }]}>
                  Women-only ride
                </Text>
                <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 12 }}>
                  Only female students from your campus can request seats
                </Text>
              </View>
              <View style={[
                styles.toggleDot,
                {
                  backgroundColor: womenOnly ? colors.pink : (isDark ? '#26344d' : '#cbd5e1'),
                  borderColor: isDark ? '#3b4a6b' : '#94a3b8',
                }
              ]} />
            </TouchableOpacity>
          )}

          {/* Auto-calculated pricing is used by HOGO platform and shown to seeker and on booking requests */}
          {hasRegisteredVehicle ? (
            isVehiclePending ? (
              <View style={{ marginTop: spacing.md }}>
                <Btn
                  label="⏳ Verification Pending (Within 24h)"
                  onPress={() => RNAlert.alert('Vehicle Under Review', 'Your vehicle was submitted for verification and will be reviewed within 24 hours. You will be able to post rides as soon as admin approves it.')}
                  style={{ backgroundColor: isDark ? '#2a2214' : '#fffbeb', borderColor: colors.accent, borderWidth: 1.5 }}
                  textStyle={{ color: colors.accent, fontWeight: '800' }}
                />
                <Text style={{ color: colors.text3, fontSize: 11, textAlign: 'center', marginTop: 6 }}>
                  Rides cannot be offered until admin verification is complete.
                </Text>
              </View>
            ) : (
              <Btn label="🚗 Post Ride on HOGO" onPress={submit} loading={loading} style={{ marginTop: spacing.md }} />
            )
          ) : (
            <Btn
              label="🚗 Add Vehicle in Profile to Offer Ride"
              onPress={() => navigation.navigate('Profile')}
              style={{
                marginTop: spacing.md,
                backgroundColor: isDark ? '#2a2214' : '#fffbeb',
                borderColor: colors.accent,
                borderWidth: 1.5,
              }}
              textStyle={{ color: colors.accent, fontWeight: '800' }}
            />
          )}
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Time Picker Modal */}
      <TimePickerModal
        visible={showTimePicker}
        value={time}
        onConfirm={(val) => setTime(val)}
        onClose={() => setShowTimePicker(false)}
      />

      {/* Floating HOGO AI Assistant Button */}
      <FloatingChatBot />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: colors.bg },
  scroll:      { padding: spacing.md, paddingBottom: 48 },
  sectionHeading: {
    color: colors.text2,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  fieldLabel:  { color: colors.text2, fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 },

  pickupSourceRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: spacing.md,
  },
  pickupSourceBtn: {
    flex: 1,
    backgroundColor: colors.surface2,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radius.lg,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickupSourceBtnActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentDim,
  },
  pickupSourceText: {
    color: colors.text2,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  pickupSourceTextActive: {
    color: colors.accent,
  },

  timeChip: {
    backgroundColor: colors.surface2,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  timeChipActive: { borderColor: colors.accent, backgroundColor: colors.accentDim },
  timeChipText: { color: colors.text2, fontSize: 12, fontWeight: '600' },
  timeChipTextActive: { color: colors.accent, fontWeight: '700' },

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

  quickTimeBtn: {
    backgroundColor: colors.surface,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.border,
  },
  quickTimeText: { color: colors.text3, fontSize: 11, fontWeight: '600' },

  vehicleChip: { borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.border, paddingHorizontal: 14, paddingVertical: 10 },
  vehicleChipActive:     { borderColor: colors.accent, backgroundColor: colors.accentDim },
  vehicleChipText:       { color: colors.text2, fontSize: 14, fontWeight: '600' },
  vehicleChipTextActive: { color: colors.accent },

  vehicleSection: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  manageVehicleBtn: {
    backgroundColor: colors.accentDim,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
  },
  manageVehicleText: { color: colors.accent, fontSize: 11, fontWeight: '700' },

  vSelectChip: {
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.md,
  },
  vSelectChipActive: { borderColor: colors.accent, backgroundColor: colors.accentDim },
  vSelectText: { color: colors.text2, fontSize: 12 },
  vSelectTextActive: { color: colors.accent, fontWeight: '700' },

  womenToggle: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.surface2, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: 14, marginTop: spacing.sm, marginBottom: spacing.md },
  womenToggleActive: { borderColor: colors.pink, backgroundColor: 'rgba(233,30,140,0.08)' },
  womenToggleTitle: { color: colors.text, fontSize: 14, fontWeight: '600', marginBottom: 2 },
  toggleDot: { width: 22, height: 22, borderRadius: 11, backgroundColor: colors.border },
  toggleDotActive: { backgroundColor: colors.pink },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  modalContent: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: spacing.lg,
    borderWidth: 1.5,
    borderColor: colors.accent,
  },
  modalTitle: { color: colors.text, fontSize: 18, fontWeight: '800', marginBottom: 4 },
  modalSub: { color: colors.text2, fontSize: 13, marginBottom: spacing.md },
  formatHintText: {
    color: colors.text3,
    fontSize: 11,
    marginTop: 4,
    marginBottom: 8,
  },
  lockedVehicleCard: {
    backgroundColor: '#0c1017',
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: radius.lg,
    padding: 14,
    marginBottom: 6,
  },
  lockedVehicleIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.accentDim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockedVehicleName: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '800',
  },
  lockedPlate: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '900',
    letterSpacing: 1,
    marginTop: 2,
  },
  lockedBadge: {
    backgroundColor: colors.green + '22',
    borderWidth: 1,
    borderColor: colors.green,
    borderRadius: radius.full,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  lockedBadgeText: {
    color: colors.green,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  lockedPolicyNote: {
    color: colors.text3,
    fontSize: 11.5,
    lineHeight: 16,
    marginTop: 10,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.08)',
    paddingTop: 8,
  },
  vChoiceChip: {
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  vChoiceChipActive: {
    backgroundColor: colors.accentDim,
    borderColor: colors.accent,
  },
  vChoiceText: {
    color: colors.text2,
    fontSize: 12,
    fontWeight: '600',
  },
  vChoiceTextActive: {
    color: colors.accent,
    fontWeight: '800',
  },
  promptProfileCard: {
    backgroundColor: '#16130b',
    borderWidth: 1.5,
    borderColor: 'rgba(0, 168, 150,0.4)',
    borderRadius: radius.xl,
    padding: spacing.lg,
    marginBottom: spacing.md,
    alignItems: 'center',
  },
  promptProfileTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 6,
  },
  promptProfileSub: {
    color: colors.text2,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    marginBottom: 14,
  },
  pendingReviewBanner: {
    backgroundColor: 'rgba(0, 168, 150,0.1)',
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: radius.xl,
    padding: 14,
    marginBottom: spacing.md,
  },
  unregisteredNoticeCard: {
    backgroundColor: '#16130b',
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: radius.xl,
    padding: spacing.lg,
    marginBottom: spacing.md,
    alignItems: 'center',
  },
  unregisteredTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 6,
  },
  unregisteredSub: {
    color: colors.text2,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    marginBottom: 12,
  },
  goToProfileBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.lg,
    paddingVertical: 12,
    paddingHorizontal: 20,
    alignItems: 'center',
    width: '100%',
  },
  goToProfileBtnText: {
    color: '#000',
    fontSize: 13.5,
    fontWeight: '800',
  },
  vTypeChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface2,
  },
  vTypeChipActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentDim,
  },
  vTypeChipText: {
    color: colors.text2,
    fontSize: 12,
    fontWeight: '700',
  },
  vTypeChipTextActive: {
    color: colors.accent,
    fontWeight: '800',
  },
  vehicleSelectChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.surface2,
    borderWidth: 1.5,
    borderColor: colors.border,
    minWidth: '45%',
  },
  vehicleSelectChipActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentDim,
  },
  vehicleSelectName: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  vehicleSelectNum: {
    color: colors.text3,
    fontSize: 11,
    fontWeight: '600',
  },
  campusChip: {
    flex: 1,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingVertical: 9,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  campusChipText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
  },
  historySection: {
    marginBottom: 8,
  },
  historyLabel: {
    color: colors.text3,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  historyChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.full,
    paddingVertical: 6,
    paddingHorizontal: 12,
    maxWidth: 240,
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
  fareCard: {
    backgroundColor: '#0d131a',
    borderWidth: 1.5,
    borderColor: '#1e3a2f',
    borderRadius: radius.lg,
    padding: 14,
    marginTop: spacing.md,
    marginBottom: spacing.xs,
  },
  fareHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  fareBadge: {
    color: '#007F73',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  fareTitle: {
    color: '#f0f6fc',
    fontSize: 15,
    fontWeight: '800',
  },
  farePriceBadge: {
    flexDirection: 'row',
    alignItems: 'baseline',
    backgroundColor: 'rgba(0, 168, 150, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(0, 168, 150, 0.35)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.md,
  },
  farePriceCurrency: {
    color: '#007F73',
    fontSize: 14,
    fontWeight: '800',
    marginRight: 2,
  },
  farePriceAmount: {
    color: '#007F73',
    fontSize: 20,
    fontWeight: '900',
  },
  farePricePer: {
    color: '#8b949e',
    fontSize: 11,
    fontWeight: '600',
    marginLeft: 3,
  },
  fareDetailsRow: {
    flexDirection: 'row',
    backgroundColor: '#161e27',
    borderRadius: radius.md,
    paddingVertical: 10,
    paddingHorizontal: 12,
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  fareDetailItem: {
    alignItems: 'center',
  },
  fareDetailLabel: {
    color: '#8b949e',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 3,
  },
  fareDetailValue: {
    color: '#e6edf3',
    fontSize: 12,
    fontWeight: '700',
  },
  fareNotice: {
    color: '#8b949e',
    fontSize: 11,
    lineHeight: 15,
  },
});
