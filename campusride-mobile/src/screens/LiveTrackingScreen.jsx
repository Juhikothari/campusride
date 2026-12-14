import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  ActivityIndicator, Alert as RNAlert, Dimensions, Linking, Modal, Platform, RefreshControl, AppState, DeviceEventEmitter,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Location from 'expo-location';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import TopHeader from '../components/TopHeader';
import LiveMapView from '../components/LiveMapView';
import FloatingChatBot from '../components/FloatingChatBot';
import CancelReasonModal from '../components/CancelReasonModal';
import { Btn, Alert, EmptyState } from '../components/UI';
import { colors, spacing, radius } from '../theme';
import * as api from '../services/api';
import { subscribeToNotifications, getSharedSocket } from '../hooks/useSocket';
import { openGoogleMaps } from '../utils/maps';
import { getDisplayUSN } from '../utils/usn';
import { openSmsOnlyComposer, resolveEmergencyPhone, dialEmergencyDirect } from '../utils/sms';

const { width: SCREEN_W } = Dimensions.get('window');

function fmt(s) {
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

function haversineDistKm(lat1, lon1, lat2, lon2) {
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default function LiveTrackingScreen({ navigation, route }) {
  const { rideId: paramRideId } = route?.params || {};
  const { user } = useAuth();
  const { isDark } = useTheme();
  const [refreshing, setRefreshing] = useState(false);

  const [activeRideId,     setActiveRideId]     = useState(paramRideId || null);
  const [tracking,         setTracking]         = useState(true);
  const [sosSent,          setSosSent]          = useState(false);
  const [sosLoading,       setSosLoading]       = useState(false);
  const [showSosModal,     setShowSosModal]     = useState(false);
  const [showCancelModal,  setShowCancelModal]  = useState(false);
  const [elapsed,          setElapsed]          = useState(0);
  const [userLat,          setUserLat]          = useState(null);
  const [userLng,          setUserLng]          = useState(null);
  const [driverCoords,     setDriverCoords]     = useState(null);
  const [pickupCoords,     setPickupCoords]     = useState(null);
  const [dropCoords,       setDropCoords]       = useState(null);
  const [routeCoordinates, setRouteCoordinates] = useState([]);
  const [leg1Coords,       setLeg1Coords]       = useState([]);
  const [leg2Coords,       setLeg2Coords]       = useState([]);
  const [leg1Steps,        setLeg1Steps]        = useState([]);
  const [leg2Steps,        setLeg2Steps]        = useState([]);
  const [showAllSteps,     setShowAllSteps]     = useState(false);
  const [leg1Distance,     setLeg1Distance]     = useState('');
  const [leg1Duration,     setLeg1Duration]     = useState('');
  const [leg2Distance,     setLeg2Distance]     = useState('');
  const [leg2Duration,     setLeg2Duration]     = useState('');
  const [routeDistance,    setRouteDistance]    = useState('');
  const [routeDuration,    setRouteDuration]    = useState('');
  const [rideInfo,         setRideInfo]         = useState(null);
  const [error,            setError]            = useState('');
  const [loading,          setLoading]          = useState(true);
  const [lookingUp,        setLookingUp]        = useState(!paramRideId);
  const [isMapExpanded,    setIsMapExpanded]    = useState(false);
  const [followDriver,     setFollowDriver]     = useState(true);
  const [driverUpdatedAt,  setDriverUpdatedAt]  = useState(null);
  const [driverStale,      setDriverStale]      = useState(false);
  const [routeUnavailable, setRouteUnavailable] = useState(false);
  const [locationBlocked,  setLocationBlocked]  = useState(false);
  const [locationMessage,  setLocationMessage]  = useState('');
  const gpsPromptedRef = useRef(false);

  // Rating Modal States (post-ride rating queue for provider & seeker)
  const [showRatingModal,  setShowRatingModal]  = useState(false);
  const [ratingQueue,      setRatingQueue]      = useState([]);
  const [ratingStars,      setRatingStars]      = useState(5);
  const [submittingRating, setSubmittingRating] = useState(false);
  const [hasRated,         setHasRated]         = useState(false);
  const promptedRatingRideRef = useRef(null);

  const timerRef = useRef(null);

  // 1. Auto-discover active ride if no rideId was passed
  useEffect(() => {
    let isMounted = true;
    if (paramRideId) {
      setActiveRideId(paramRideId);
      setLookingUp(false);
      return;
    }

    const findActiveRide = async () => {
      try {
        setLookingUp(true);
        // Check provider active rides
        const myRides = await api.getMyRides().catch(() => []);
        const activeProviderRide = myRides.find(r => r.status === 'in-progress' || r.status === 'active');
        if (activeProviderRide && isMounted) {
          setActiveRideId(activeProviderRide._id);
          setLookingUp(false);
          return;
        }

        // Check seeker active bookings
        const myBookings = await api.getMyBookings().catch(() => []);
        const activeBooking = myBookings.find(b =>
          b.status === 'accepted' && (b.rideId?.status === 'in-progress' || b.rideId?.status === 'active')
        );
        if (activeBooking?.rideId && isMounted) {
          setActiveRideId(activeBooking.rideId._id || activeBooking.rideId);
          setLookingUp(false);
          return;
        }
      } catch (err) {
        console.log('Error looking up active ride:', err);
      } finally {
        if (isMounted) setLookingUp(false);
      }
    };

    findActiveRide();
    return () => { isMounted = false; };
  }, [paramRideId]);

  // 2. Fetch ride info & calculate ETA
  useEffect(() => {
    if (!activeRideId) {
      setLoading(false);
      return;
    }

    let isMounted = true;
    setLoading(true);
    setError('');

    api.getRideById(activeRideId)
      .then(async (data) => {
        if (!isMounted) return;
        setRideInfo(data);

        const parseCoord = (loc) => {
          if (!loc) return null;
          if (loc.lat && loc.lng) return { lat: parseFloat(loc.lat), lng: parseFloat(loc.lng) };
          if (Array.isArray(loc.coordinates) && loc.coordinates.length >= 2) {
            const c0 = parseFloat(loc.coordinates[0]);
            const c1 = parseFloat(loc.coordinates[1]);
            // India coordinates: Longitude > 50, Latitude < 40
            if (c0 > 50) return { lat: c1, lng: c0 };
            return { lat: c0, lng: c1 };
          }
          return null;
        };

        const pickupPt = parseCoord(data?.pickup);
        const dropPt   = parseCoord(data?.drop);

        if (pickupPt?.lat && pickupPt?.lng) {
          setPickupCoords({ latitude: pickupPt.lat, longitude: pickupPt.lng });
        }
        if (dropPt?.lat && dropPt?.lng) {
          setDropCoords({ latitude: dropPt.lat, longitude: dropPt.lng });
        }

        // Fetch real OSM road route via backend OSRM proxy (never fabricate route distances/times)
        if (pickupPt?.lat && pickupPt?.lng && dropPt?.lat && dropPt?.lng) {
          try {
            const routeData = await api.getOptimalRoute(pickupPt.lat, pickupPt.lng, dropPt.lat, dropPt.lng);
            if (isMounted && routeData) {
              if (routeData.routeAvailable === false) {
                setRouteUnavailable(true);
                setRouteDistance('');
                setRouteDuration('');
                setRouteCoordinates([]);
              } else {
                setRouteUnavailable(false);
                setRouteDistance(routeData.distanceKm ? `${routeData.distanceKm} km` : '');
                setRouteDuration(routeData.durationMin ? `${routeData.durationMin} mins` : '');
                if (Array.isArray(routeData.coordinates) && routeData.coordinates.length > 0) {
                  setRouteCoordinates(routeData.coordinates);
                }
              }
            }
          } catch (e) {
            if (isMounted) setRouteUnavailable(true);
          }
        }
      })
      .catch((e) => {
        if (isMounted) setError(e.message || 'Failed to load ride details');
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => { isMounted = false; };
  }, [activeRideId]);

  // Real-time synchronization for arrival, checklist, stop pickups, and ride completion
  useEffect(() => {
    const refreshRideSnapshot = () => {
      if (!activeRideId) return;
      api.getRideById(activeRideId).then(fresh => {
        if (fresh) setRideInfo(fresh);
      }).catch(() => {});
    };

    const unsub = subscribeToNotifications((event, data) => {
      if (data?.rideId && String(data.rideId) !== String(activeRideId)) return;
      if (event === 'riderArrivedAtSeeker' || event === 'rider-arrived') {
        refreshRideSnapshot();
        const myBookingId = rideInfo?.myBooking?._id ? String(rideInfo.myBooking._id) : null;
        const targetBookingId = data?.bookingId ? String(data.bookingId) : null;
        if (!isDriver && (!targetBookingId || !myBookingId || targetBookingId === myBookingId)) {
          RNAlert.alert(
            '📍 Your Buddy Has Arrived!',
            'Your buddy has arrived at your pickup location! Please meet them and complete your safety checklist.',
            [{ text: 'OK' }]
          );
        }
      } else if (event === 'checklistCompleted') {
        setRideInfo(prev => {
          if (!prev) return prev;
          const myUid = user?._id || user?.id || user?.userId;
          const myBookingId = prev.myBooking?._id ? String(prev.myBooking._id) : null;
          const isMyChecklistEvent = Boolean(
            (myBookingId && data?.bookingId && String(data.bookingId) === myBookingId) ||
            (myUid && data?.seekerId && String(data.seekerId) === String(myUid))
          );
          const nextPax = Array.isArray(prev.passengers)
            ? prev.passengers.map(p => {
                const matchBooking = data?.bookingId && String(p._id || p.bookingId) === String(data.bookingId);
                const matchSeeker = data?.seekerId && String(p.seeker?._id || p.seeker?.id || p.seeker) === String(data.seekerId);
                return (matchBooking || matchSeeker) ? { ...p, checklistCompleted: true } : p;
              })
            : prev.passengers;
          const acceptedPax = Array.isArray(nextPax) ? nextPax.filter(p => p.status === 'accepted') : [];
          const allAcceptedDone = acceptedPax.length > 0 && acceptedPax.every(p => Boolean(p.checklistCompleted));
          return {
            ...prev,
            myBooking: isMyChecklistEvent && prev.myBooking
              ? { ...prev.myBooking, checklistCompleted: true }
              : prev.myBooking,
            seekerChecklistCompleted: typeof data?.seekerChecklistCompleted === 'boolean'
              ? data.seekerChecklistCompleted
              : allAcceptedDone,
            passengers: nextPax,
          };
        });
        refreshRideSnapshot();
      } else if (event === 'stop-updated' || event === 'passengerPickedUp') {
        refreshRideSnapshot();
      } else if (event === 'rideStarted') {
        setRideInfo(prev => prev ? ({ ...prev, status: 'in-progress' }) : prev);
        refreshRideSnapshot();
      } else if (event === 'rideCompleted') {
        setRideInfo(prev => prev ? ({ ...prev, status: 'completed' }) : prev);
      } else if (event === 'rideCancelled') {
        setRideInfo(prev => prev ? ({ ...prev, status: 'cancelled', cancelReason: data?.reason || prev.cancelReason }) : prev);
        refreshRideSnapshot();
      } else if (event === 'booking-cancelled' || event === 'active-trip-changed' || event === 'new-booking' || event === 'booking-response') {
        if (event === 'booking-response' && data?.status === 'cancelled') {
          setRideInfo(prev => prev ? ({ ...prev, status: 'cancelled', cancelReason: data?.reason || prev.cancelReason }) : prev);
        }
        refreshRideSnapshot();
      }
    });
    return () => unsub();
  }, [activeRideId, isDriver, rideInfo?.myBooking?._id]);

  // Screen focus listener to refresh ride info
  useEffect(() => {
    if (!activeRideId) return;
    const unsubFocus = navigation?.addListener ? navigation.addListener('focus', () => {
      api.getRideById(activeRideId).then(data => {
        if (data) setRideInfo(data);
      }).catch(() => {});
    }) : () => {};
    return () => unsubFocus();
  }, [activeRideId, navigation]);

  const isDriver = Boolean(
    user?._id === (rideInfo?.providerId?._id || rideInfo?.providerId) ||
    user?.id === (rideInfo?.providerId?._id || rideInfo?.providerId) ||
    (user?.email && rideInfo?.providerId?.email && user.email === rideInfo.providerId.email)
  );

  const extractLatLng = (loc) => {
    if (!loc) return null;
    if (loc.lat != null && loc.lng != null) return { lat: Number(loc.lat), lng: Number(loc.lng) };
    if (loc.latitude != null && loc.longitude != null) return { lat: Number(loc.latitude), lng: Number(loc.longitude) };
    if (Array.isArray(loc.coordinates) && loc.coordinates.length >= 2) {
      const c0 = parseFloat(loc.coordinates[0]);
      const c1 = parseFloat(loc.coordinates[1]);
      if (!Number.isFinite(c0) || !Number.isFinite(c1)) return null;
      return c0 > 50 ? { lat: c1, lng: c0 } : { lat: c0, lng: c1 };
    }
    return null;
  };

  const acceptedPassengers = useMemo(
    () => (Array.isArray(rideInfo?.passengers) ? rideInfo.passengers : []).filter(p => p.status === 'accepted'),
    [rideInfo?.passengers]
  );

  const acceptedPassenger = useMemo(
    () => acceptedPassengers.find(p => p.stopStatus === 'waiting') || acceptedPassengers[0] || null,
    [acceptedPassengers]
  );

  const driverSeekerPickupLoc = useMemo(
    () => acceptedPassenger?.pickupLocation || acceptedPassenger?.seeker?.pickupLocation || null,
    [acceptedPassenger]
  );

  const driverSeekerPickupAddress = useMemo(
    () => driverSeekerPickupLoc?.address || acceptedPassenger?.pickupAddress || rideInfo?.pickup?.address || 'Pickup Location',
    [driverSeekerPickupLoc, acceptedPassenger, rideInfo?.pickup?.address]
  );

  // Driver routes to accepted Seeker's pickup (same location as ASSIGNED BUDDY DETAILS); Seeker sees own pickup
  const effectivePickupCoord = useMemo(() => {
    if (!isDriver) {
      const mbPickup = rideInfo?.myBooking?.pickup;
      if (mbPickup) {
        const pt = extractLatLng(mbPickup);
        if (pt) return { latitude: pt.lat, longitude: pt.lng, address: mbPickup.address };
      }
      return null;
    }
    const seekerPt = extractLatLng(driverSeekerPickupLoc);
    if (seekerPt) {
      return { latitude: seekerPt.lat, longitude: seekerPt.lng, address: driverSeekerPickupAddress };
    }
    return pickupCoords ? { latitude: pickupCoords.latitude, longitude: pickupCoords.longitude, address: rideInfo?.pickup?.address } : null;
  }, [isDriver, rideInfo?.myBooking?.pickup, driverSeekerPickupLoc, driverSeekerPickupAddress, pickupCoords, rideInfo?.pickup?.address]);

  const effectiveDropCoord = useMemo(() => {
    if (!isDriver && rideInfo?.myBooking?.drop) {
      const pt = extractLatLng(rideInfo.myBooking.drop);
      if (pt) return { latitude: pt.lat, longitude: pt.lng, address: rideInfo.myBooking.drop.address };
    }
    return dropCoords ? { latitude: dropCoords.latitude, longitude: dropCoords.longitude, address: rideInfo?.drop?.address } : null;
  }, [isDriver, rideInfo?.myBooking?.drop, dropCoords, rideInfo?.drop?.address]);

  // 3. Elapsed ride timer (memoized map props prevent 1s re-renders from jumping/reloading MapLibre)
  const mapPickupProp = useMemo(
    () => (effectivePickupCoord ? { lat: effectivePickupCoord.latitude, lng: effectivePickupCoord.longitude, label: effectivePickupCoord.address || rideInfo?.pickup?.address } : null),
    [effectivePickupCoord, rideInfo?.pickup?.address]
  );

  const mapDropProp = useMemo(
    () => (effectiveDropCoord ? { lat: effectiveDropCoord.latitude, lng: effectiveDropCoord.longitude, label: effectiveDropCoord.address || rideInfo?.drop?.address } : null),
    [effectiveDropCoord, rideInfo?.drop?.address]
  );

  const mapDriverProp = useMemo(
    () => (effectiveDriverCoords ? { lat: effectiveDriverCoords.latitude, lng: effectiveDriverCoords.longitude } : null),
    [effectiveDriverCoords?.latitude, effectiveDriverCoords?.longitude]
  );

  const ptsNear = (a, b, tol = 0.0008) =>
    Boolean(a && b && Math.abs(a.lat - b.lat) < tol && Math.abs(a.lng - b.lng) < tol);

  const { extraPickups: mapExtraPickups, extraDrops: mapExtraDrops } = useMemo(() => {
    const pickups = [];
    const drops = [];
    if (isDriver) {
      const finalDropPt = extractLatLng(rideInfo?.drop);
      acceptedPassengers.forEach((p, i) => {
        const usn = getDisplayUSN(p.seeker, `Seeker ${i + 1}`);
        const pLoc = p.pickupLocation || p.seeker?.pickupLocation;
        const pPt = extractLatLng(pLoc);
        if (pPt) {
          const existingP = pickups.find(item => ptsNear(item, pPt));
          if (existingP) {
            if (!existingP.usn.includes(usn)) {
              existingP.usn = `${existingP.usn}, ${usn}`;
              existingP.label = existingP.usn;
            }
          } else {
            pickups.push({
              lat: pPt.lat,
              lng: pPt.lng,
              usn,
              label: usn,
              address: pLoc?.address || p.pickupAddress || '',
              bookingId: p.bookingId,
              stopStatus: p.stopStatus || 'waiting',
            });
          }
        }

        const dLoc = p.dropLocation || p.seeker?.dropLocation || rideInfo?.drop;
        const dPt = extractLatLng(dLoc);
        if (dPt && !(finalDropPt && ptsNear(dPt, finalDropPt))) {
          const existingD = drops.find(item => ptsNear(item, dPt));
          if (existingD) {
            if (!existingD.usn.includes(usn)) {
              existingD.usn = `${existingD.usn}, ${usn}`;
              existingD.label = existingD.usn;
            }
          } else {
            drops.push({
              lat: dPt.lat,
              lng: dPt.lng,
              usn,
              label: usn,
              address: dLoc?.address || p.dropAddress || rideInfo?.drop?.address || '',
            });
          }
        }
      });
    }
    // Seeker view keeps ONLY seeker's own single drop marker in mapDropProp (no extraDrops or duplicate pins)
    return { extraPickups: pickups, extraDrops: drops };
  }, [isDriver, acceptedPassengers, rideInfo?.drop]);

  useEffect(() => {
    if (!tracking) return;
    timerRef.current = setInterval(() => setElapsed(e => e + 1), 1000);
    return () => clearInterval(timerRef.current);
  }, [tracking]);

  const effectiveDriverCoords = isDriver
    ? (userLat && userLng ? { latitude: userLat, longitude: userLng } : (driverCoords || pickupCoords))
    : (driverCoords || pickupCoords || (userLat && userLng ? { latitude: userLat, longitude: userLng } : null));

  const fallbackLeg1Stats = useMemo(() => {
    if (!effectiveDriverCoords || !effectivePickupCoord) return { distText: '', etaText: '' };
    const dist = haversineDistKm(
      Number(effectiveDriverCoords.latitude),
      Number(effectiveDriverCoords.longitude),
      Number(effectivePickupCoord.latitude),
      Number(effectivePickupCoord.longitude)
    );
    if (!Number.isFinite(dist)) return { distText: '', etaText: '' };
    const mins = Math.max(1, Math.round((dist / 22) * 60));
    return {
      distText: dist < 0.2 ? 'Nearby (<200m)' : `${dist.toFixed(1)} km`,
      etaText: `~${mins} min`,
    };
  }, [
    effectiveDriverCoords?.latitude,
    effectiveDriverCoords?.longitude,
    effectivePickupCoord?.latitude,
    effectivePickupCoord?.longitude,
  ]);

  const requestDeviceLocationAccess = useCallback(async (fromUserAction = false) => {
    try {
      const servicesEnabled = await Location.hasServicesEnabledAsync().catch(() => true);
      if (!servicesEnabled) {
        setLocationBlocked(true);
        setLocationMessage('Phone GPS / Location is turned off. Enable Location to start live route tracking.');
        if (fromUserAction || !gpsPromptedRef.current) {
          gpsPromptedRef.current = true;
          try {
            if (Platform.OS === 'android' && Location.enableNetworkProviderAsync) {
              await Location.enableNetworkProviderAsync();
              const nowEnabled = await Location.hasServicesEnabledAsync().catch(() => false);
              if (nowEnabled) {
                setLocationBlocked(false);
                setLocationMessage('');
                return true;
              }
            }
          } catch {}
          RNAlert.alert(
            '📍 Location Required',
            'Please turn on Location Services in your phone settings so HOGO can capture your start point and track live movement.',
            [
              { text: 'Not Now', style: 'cancel' },
              { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => {}) },
            ]
          );
        }
        return false;
      }

      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') {
        setLocationBlocked(true);
        setLocationMessage('Location permission denied. Grant location access to show your live start point.');
        if (fromUserAction || !gpsPromptedRef.current) {
          gpsPromptedRef.current = true;
          RNAlert.alert(
            '📍 Allow Location Access',
            'HOGO needs location permission to track your vehicle live and set your start point.',
            [
              { text: 'Later', style: 'cancel' },
              { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => {}) },
            ]
          );
        }
        return false;
      }

      setLocationBlocked(false);
      setLocationMessage('');
      return true;
    } catch {
      return false;
    }
  }, []);

  // 4. Immediate GPS lock + high-frequency watch (live moving vehicle pointer) + AppState re-check
  useEffect(() => {
    if (!tracking || !activeRideId) return;
    let sub = null;
    let mounted = true;

    const pushCoords = (latitude, longitude) => {
      if (!mounted) return;
      setUserLat(latitude);
      setUserLng(longitude);
      setLocationBlocked(false);
      setLocationMessage('');
      if (activeRideId && isDriver) {
        api.updateLocation({ rideId: activeRideId, latitude, longitude }).catch(() => {});
      }
    };

    const startWatch = async () => {
      const ok = await requestDeviceLocationAccess(false);
      if (!ok || !mounted) return;
      try {
        const quickPos = await Promise.race([
          Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
          new Promise(r => setTimeout(() => r(null), 3000)),
        ]);
        if (quickPos?.coords?.latitude && quickPos?.coords?.longitude) {
          pushCoords(quickPos.coords.latitude, quickPos.coords.longitude);
        } else {
          const last = await Location.getLastKnownPositionAsync().catch(() => null);
          if (last?.coords?.latitude && last?.coords?.longitude) {
            pushCoords(last.coords.latitude, last.coords.longitude);
          }
        }
        if (!mounted) return;
        sub = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, distanceInterval: 4, timeInterval: 3000 },
          (loc) => {
            if (loc?.coords?.latitude && loc?.coords?.longitude) {
              pushCoords(loc.coords.latitude, loc.coords.longitude);
            }
          }
        );
      } catch (e) {
        console.log('Location watch error:', e);
      }
    };

    startWatch();
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && !sub) {
        startWatch();
      }
    });

    return () => {
      mounted = false;
      sub?.remove?.();
      appSub?.remove?.();
    };
  }, [tracking, activeRideId, isDriver, requestDeviceLocationAccess]);

  // 5. Real-time Socket.IO driver updates + fast 4s tracking poll & 8s ride status sync
  useEffect(() => {
    if (!activeRideId || !tracking) return;
    let isMounted = true;

    const applyDriverLocation = (lat, lng, timestamp = Date.now()) => {
      if (!isMounted || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return;
      setDriverCoords({ latitude: Number(lat), longitude: Number(lng) });
      setDriverUpdatedAt(timestamp);
      setDriverStale(false);
    };

    const socket = getSharedSocket(user?._id || user?.id, user?.role);
    const joinRideRoom = () => {
      try { socket?.emit('join-ride', activeRideId); } catch {}
    };
    const onLocationUpdate = (payload) => {
      if (payload?.rideId && String(payload.rideId) !== String(activeRideId)) return;
      if (payload?.latitude != null && payload?.longitude != null) {
        applyDriverLocation(payload.latitude, payload.longitude, Date.now());
      }
    };

    if (socket) {
      if (socket.connected) joinRideRoom();
      socket.on('connect', joinRideRoom);
      socket.on('locationUpdate', onLocationUpdate);
    }

    const fetchDriverPosition = async () => {
      try {
        const trk = await api.getTracking(activeRideId);
        if (!isMounted) return;
        const latestLoc = Array.isArray(trk?.locations) && trk.locations.length > 0
          ? trk.locations[trk.locations.length - 1]
          : null;
        if (latestLoc?.lat != null && latestLoc?.lng != null) {
          const ts = latestLoc.time ? new Date(latestLoc.time).getTime() : Date.now();
          applyDriverLocation(latestLoc.lat, latestLoc.lng, ts);
          setDriverStale(Date.now() - ts > 45000);
        } else if (trk?.currentLocation?.coordinates && Array.isArray(trk.currentLocation.coordinates)) {
          const [c0, c1] = trk.currentLocation.coordinates;
          const lat = c0 > 50 ? c1 : c0;
          const lng = c0 > 50 ? c0 : c1;
          if (lat && lng) applyDriverLocation(lat, lng, Date.now());
        }
      } catch (e) {}
    };

    const syncRideState = async () => {
      try {
        const fresh = await api.getRideById(activeRideId);
        if (isMounted && fresh) setRideInfo(fresh);
      } catch {}
    };

    if (rideInfo?.providerLocation?.lat != null && rideInfo?.providerLocation?.lng != null && !driverCoords) {
      applyDriverLocation(
        rideInfo.providerLocation.lat,
        rideInfo.providerLocation.lng,
        rideInfo.providerLocation.time ? new Date(rideInfo.providerLocation.time).getTime() : Date.now()
      );
    }

    fetchDriverPosition();
    const pollInterval = setInterval(fetchDriverPosition, 4000);
    const ridePollInterval = setInterval(syncRideState, 8000);
    const staleTimer = setInterval(() => {
      setDriverUpdatedAt(prevTs => {
        if (prevTs && Date.now() - prevTs > 45000) {
          setDriverStale(true);
        }
        return prevTs;
      });
    }, 10000);

    return () => {
      isMounted = false;
      clearInterval(pollInterval);
      clearInterval(ridePollInterval);
      clearInterval(staleTimer);
      if (socket) {
        socket.off('connect', joinRideRoom);
        socket.off('locationUpdate', onLocationUpdate);
      }
    };
  }, [activeRideId, tracking, user?._id, user?.id, user?.role]);

  // 6. Calculate Multi-Stop Leg 1 (Driver -> Seeker 1 Pickup -> Seeker 2 Pickup ...)
  const serializedExtraPickups = useMemo(
    () => (mapExtraPickups || []).map(p => `${Number(p.lat).toFixed(4)},${Number(p.lng).toFixed(4)}`).join('|'),
    [mapExtraPickups]
  );

  useEffect(() => {
    if (!effectiveDriverCoords?.latitude || !effectiveDriverCoords?.longitude) return;
    const pickupTargets = isDriver && mapExtraPickups.length > 0
      ? mapExtraPickups.map(p => ({ lat: p.lat, lng: p.lng }))
      : (effectivePickupCoord?.latitude && effectivePickupCoord?.longitude
          ? [{ lat: effectivePickupCoord.latitude, lng: effectivePickupCoord.longitude }]
          : []);
    if (pickupTargets.length === 0) return;

    let isMounted = true;
    const lastPickup = pickupTargets[pickupTargets.length - 1];
    const waypoints = pickupTargets.slice(0, -1);

    const applyLeg1Result = (data) => {
      if (!isMounted || !data) return;
      setLeg1Distance(data.distanceKm ? `${data.distanceKm} km` : '');
      setLeg1Duration(data.durationMin ? `${data.durationMin} mins` : '');
      if (Array.isArray(data.coordinates) && data.coordinates.length > 0) {
        setLeg1Coords(data.coordinates);
      }
      if (Array.isArray(data.steps) && data.steps.length > 0) {
        setLeg1Steps(data.steps);
      }
    };

    (async () => {
      try {
        const data = await api.getOptimalRoute(
          effectiveDriverCoords.latitude,
          effectiveDriverCoords.longitude,
          lastPickup.lat,
          lastPickup.lng,
          waypoints
        );
        if (data && data.routeAvailable !== false && Array.isArray(data.coordinates) && data.coordinates.length > 1) {
          applyLeg1Result(data);
          return;
        }
        // Sequential segment fallback across ALL seeker pickup points
        const allPts = [
          { lat: effectiveDriverCoords.latitude, lng: effectiveDriverCoords.longitude },
          ...pickupTargets,
        ];
        const stitchedCoords = [];
        const stitchedSteps = [];
        let totalDist = 0;
        let totalDur = 0;
        for (let i = 0; i < allPts.length - 1; i++) {
          const seg = await api.getOptimalRoute(allPts[i].lat, allPts[i].lng, allPts[i + 1].lat, allPts[i + 1].lng).catch(() => null);
          if (seg?.coordinates?.length) stitchedCoords.push(...seg.coordinates);
          if (seg?.steps?.length) stitchedSteps.push(...seg.steps);
          if (seg?.distanceKm) totalDist += parseFloat(seg.distanceKm) || 0;
          if (seg?.durationMin) totalDur += parseFloat(seg.durationMin) || 0;
        }
        if (stitchedCoords.length > 1) {
          applyLeg1Result({
            distanceKm: totalDist > 0 ? totalDist.toFixed(1) : '',
            durationMin: totalDur > 0 ? Math.round(totalDur) : '',
            coordinates: stitchedCoords,
            steps: stitchedSteps,
          });
        }
      } catch {}
    })();

    return () => { isMounted = false; };
  }, [isDriver, effectiveDriverCoords?.latitude, effectiveDriverCoords?.longitude, effectivePickupCoord?.latitude, effectivePickupCoord?.longitude, serializedExtraPickups]);

  // Leg 2: Last Seeker Pickup Point -> Distinct Seeker Drop(s) -> Final Destination
  const serializedExtraDrops = useMemo(
    () => (mapExtraDrops || []).map(d => `${Number(d.lat).toFixed(4)},${Number(d.lng).toFixed(4)}`).join('|'),
    [mapExtraDrops]
  );

  useEffect(() => {
    const leg2Origin = (isDriver && mapExtraPickups.length > 0)
      ? { latitude: mapExtraPickups[mapExtraPickups.length - 1].lat, longitude: mapExtraPickups[mapExtraPickups.length - 1].lng }
      : effectivePickupCoord;
    if (!leg2Origin?.latitude || !leg2Origin?.longitude || !effectiveDropCoord?.latitude || !effectiveDropCoord?.longitude) return;
    let isMounted = true;

    const distinctDrops = [];
    if (isDriver && Array.isArray(mapExtraDrops)) {
      for (const d of mapExtraDrops) {
        if (!Number.isFinite(d.lat) || !Number.isFinite(d.lng)) continue;
        const matchesDest =
          Math.abs(d.lat - effectiveDropCoord.latitude) < 0.0008 &&
          Math.abs(d.lng - effectiveDropCoord.longitude) < 0.0008;
        const alreadyAdded = distinctDrops.some(
          ex => Math.abs(ex.lat - d.lat) < 0.0008 && Math.abs(ex.lng - d.lng) < 0.0008
        );
        if (!matchesDest && !alreadyAdded) {
          distinctDrops.push({ lat: d.lat, lng: d.lng });
        }
      }
    }

    const applyLeg2Result = (data) => {
      if (!isMounted || !data) return;
      setLeg2Distance(data.distanceKm ? `${data.distanceKm} km` : '');
      setLeg2Duration(data.durationMin ? `${data.durationMin} mins` : '');
      setRouteDistance(data.distanceKm ? `${data.distanceKm} km` : '');
      setRouteDuration(data.durationMin ? `${data.durationMin} mins` : '');
      if (Array.isArray(data.coordinates) && data.coordinates.length > 0) {
        setLeg2Coords(data.coordinates);
        setRouteCoordinates(data.coordinates);
      }
      if (Array.isArray(data.steps) && data.steps.length > 0) {
        setLeg2Steps(data.steps);
      }
    };

    (async () => {
      try {
        const data = await api.getOptimalRoute(
          leg2Origin.latitude,
          leg2Origin.longitude,
          effectiveDropCoord.latitude,
          effectiveDropCoord.longitude,
          distinctDrops
        );
        if (data && data.routeAvailable !== false && Array.isArray(data.coordinates) && data.coordinates.length > 1) {
          applyLeg2Result(data);
          return;
        }
        // Sequential segment fallback if multi-waypoint directions return empty: Last Pickup -> Drop -> Destination
        if (distinctDrops.length > 0) {
          const allPts = [
            { lat: leg2Origin.latitude, lng: leg2Origin.longitude },
            ...distinctDrops,
            { lat: effectiveDropCoord.latitude, lng: effectiveDropCoord.longitude },
          ];
          const stitchedCoords = [];
          const stitchedSteps = [];
          let totalDist = 0;
          let totalDur = 0;
          for (let i = 0; i < allPts.length - 1; i++) {
            const seg = await api.getOptimalRoute(allPts[i].lat, allPts[i].lng, allPts[i + 1].lat, allPts[i + 1].lng).catch(() => null);
            if (seg?.coordinates?.length) stitchedCoords.push(...seg.coordinates);
            if (seg?.steps?.length) stitchedSteps.push(...seg.steps);
            if (seg?.distanceKm) totalDist += parseFloat(seg.distanceKm) || 0;
            if (seg?.durationMin) totalDur += parseFloat(seg.durationMin) || 0;
          }
          if (stitchedCoords.length > 1) {
            applyLeg2Result({
              distanceKm: totalDist > 0 ? totalDist.toFixed(1) : '',
              durationMin: totalDur > 0 ? Math.round(totalDur) : '',
              coordinates: stitchedCoords,
              steps: stitchedSteps,
            });
          }
        }
      } catch {}
    })();

    return () => { isMounted = false; };
  }, [isDriver, effectivePickupCoord?.latitude, effectivePickupCoord?.longitude, effectiveDropCoord?.latitude, effectiveDropCoord?.longitude, serializedExtraDrops]);

  const getEmergencyContactNumber = useCallback(async () => {
    return resolveEmergencyPhone(user);
  }, [user]);

  const handleSendSosSms = useCallback(async () => {
    setSosLoading(true);
    try {
      const cleanPhone = await getEmergencyContactNumber();
      const mapUrl = (userLat && userLng) ? `https://maps.google.com/?q=${userLat},${userLng}` : '';
      const userName = user?.name || user?.usn || 'Campus Commuter';
      const smsMsg = `🚨 EMERGENCY SOS! I need immediate help during my campus commute on Hogo! Official mail: admin@hogo.company\nCommuter: ${userName}\nLive GPS Location: ${mapUrl || 'Active on ride route'}`;
      await openSmsOnlyComposer(cleanPhone, smsMsg);

      api.triggerSOS({
        rideId: activeRideId,
        lat: userLat,
        lng: userLng,
        message: 'Emergency SOS SMS sent from Hogo live tracking (admin@hogo.company)',
      }).catch(err => console.log('SOS backend notice:', err?.message));
    } catch (e) {
      console.log('SOS SMS error:', e);
    } finally {
      setSosLoading(false);
    }
  }, [activeRideId, userLat, userLng, user, getEmergencyContactNumber]);

  const [sosFallbackPhone, setSosFallbackPhone] = useState('');
  const [sosNeedsDeviceSms, setSosNeedsDeviceSms] = useState(false);
  const [activeSosId, setActiveSosId] = useState(null);
  const [sosContactsStatus, setSosContactsStatus] = useState([]);
  const lastSosLocSentAtRef = useRef(0);

  // Persist last known GPS so SOS still captures best available location if live GPS fails or permission is denied
  useEffect(() => {
    if (userLat && userLng) {
      AsyncStorage.setItem('@last_known_gps', JSON.stringify({ lat: userLat, lng: userLng, ts: Date.now() })).catch(() => {});
    }
  }, [userLat, userLng]);

  // Periodically share active SOS GPS location updates while SOS remains active
  useEffect(() => {
    if (!sosSent || !activeSosId || !userLat || !userLng) return;
    const now = Date.now();
    if (now - lastSosLocSentAtRef.current < 30000) return;
    lastSosLocSentAtRef.current = now;
    api.updateSOSLocation(activeSosId, { lat: userLat, lng: userLng }).catch(() => {});
  }, [sosSent, activeSosId, userLat, userLng]);

  const openDeviceSosSms = useCallback(async (phoneOverride = '') => {
    const cleanPhone = phoneOverride || sosFallbackPhone || (await getEmergencyContactNumber());
    const mapUrl = (userLat && userLng) ? `https://maps.google.com/?q=${userLat},${userLng}` : '';
    const userName = user?.name || user?.usn || 'Campus Commuter';
    const smsMsg = `🚨 EMERGENCY SOS! I need immediate help during my campus commute on HOGO!\nCommuter: ${userName}\nLive GPS Location: ${mapUrl || 'Active on ride route'}`;
    await openSmsOnlyComposer(cleanPhone, smsMsg);
  }, [sosFallbackPhone, getEmergencyContactNumber, userLat, userLng, user]);

  const handleDialSosCall = useCallback(async () => {
    await dialEmergencyDirect('112');
  }, []);

  const triggerSOS = useCallback(() => {
    setShowSosModal(true);
  }, []);

  const [actionLoading, setActionLoading] = useState(false);
  const [currentStopIdx, setCurrentStopIdx] = useState(1);

  useEffect(() => {
    if (!activeRideId) return;
    AsyncStorage.getItem(`@ride_stop_idx_${activeRideId}`).then(val => {
      if (val !== null) {
        const parsed = parseInt(val, 10);
        if (!isNaN(parsed)) setCurrentStopIdx(parsed);
      }
    }).catch(() => {});
  }, [activeRideId]);

  const advanceStop = (nextIdx) => {
    setCurrentStopIdx(nextIdx);
    if (activeRideId) {
      AsyncStorage.setItem(`@ride_stop_idx_${activeRideId}`, String(nextIdx)).catch(() => {});
    }
  };

  // Auto-ordered stops sequence: Start → Pickup A → Pickup B / Drop A → Drop B → Destination
  const orderedStops = React.useMemo(() => {
    if (!rideInfo) return [];
    const stops = [];

    // Stop 0: Start
    stops.push({
      id: 'start',
      type: 'start',
      title: 'Start Location',
      label: 'Start',
      address: rideInfo?.pickup?.address || 'Start Location',
      lat: pickupCoords?.latitude || rideInfo?.pickup?.coordinates?.[1],
      lng: pickupCoords?.longitude || rideInfo?.pickup?.coordinates?.[0],
    });

    const passengers = (rideInfo?.passengers || []).filter(p => p.status === 'accepted');

    // Pickups
    passengers.forEach((p, idx) => {
      const usn = p.seeker?.usn && p.seeker.usn.toUpperCase() !== 'STUDENT'
        ? (p.seeker.usn.length > 3 ? p.seeker.usn.slice(-3).toUpperCase() : p.seeker.usn.toUpperCase())
        : `Buddy ${idx + 1}`;
      const pLoc = p.pickupLocation || p.seeker?.pickupLocation || rideInfo?.pickup;
      const lat = pLoc?.lat || (Array.isArray(pLoc?.coordinates) ? pLoc.coordinates[1] : null) || rideInfo?.pickup?.coordinates?.[1];
      const lng = pLoc?.lng || (Array.isArray(pLoc?.coordinates) ? pLoc.coordinates[0] : null) || rideInfo?.pickup?.coordinates?.[0];
      stops.push({
        id: `pickup_${p.bookingId || idx}`,
        type: 'pickup',
        title: `Pick up USN: ${usn}`,
        label: `Pick up ${usn}`,
        usn,
        bookingId: p.bookingId,
        address: pLoc?.address || rideInfo?.pickup?.address || 'Pickup Point',
        lat,
        lng,
      });
    });

    // Drops
    passengers.forEach((p, idx) => {
      const usn = p.seeker?.usn && p.seeker.usn.toUpperCase() !== 'STUDENT'
        ? (p.seeker.usn.length > 3 ? p.seeker.usn.slice(-3).toUpperCase() : p.seeker.usn.toUpperCase())
        : `Buddy ${idx + 1}`;
      const dLoc = p.dropLocation || rideInfo?.drop;
      const lat = dLoc?.lat || (Array.isArray(dLoc?.coordinates) ? dLoc.coordinates[1] : null) || dropCoords?.latitude || rideInfo?.drop?.coordinates?.[1];
      const lng = dLoc?.lng || (Array.isArray(dLoc?.coordinates) ? dLoc.coordinates[0] : null) || dropCoords?.longitude || rideInfo?.drop?.coordinates?.[0];
      stops.push({
        id: `drop_${p.bookingId || idx}`,
        type: 'drop',
        title: `Drop USN: ${usn}`,
        label: `Drop ${usn}`,
        usn,
        bookingId: p.bookingId,
        address: dLoc?.address || rideInfo?.drop?.address || 'Drop Point',
        lat,
        lng,
      });
    });

    // Destination
    stops.push({
      id: 'destination',
      type: 'destination',
      title: 'Destination',
      label: 'Destination',
      address: rideInfo?.drop?.address || 'Destination',
      lat: dropCoords?.latitude || rideInfo?.drop?.coordinates?.[1],
      lng: dropCoords?.longitude || rideInfo?.drop?.coordinates?.[0],
    });

    return stops;
  }, [rideInfo, pickupCoords, dropCoords]);

  const safeStopIdx = Math.min(Math.max(1, currentStopIdx), Math.max(1, orderedStops.length - 1));
  const activeStop = orderedStops[safeStopIdx] || orderedStops[orderedStops.length - 1] || orderedStops[0];

  const handleStartNavigation = async () => {
    if (rideInfo?.status === 'active') {
      try {
        await api.startRide(activeRideId);
        setRideInfo(prev => ({ ...prev, status: 'in-progress' }));
      } catch (err) {
        console.log('Start ride note:', err?.message);
      }
    }
    openDirectionsInGoogleMaps();
  };

  const handleArrivedAtSeeker = async (bookingId = null) => {
    setActionLoading(true);
    try {
      await api.markArrivedAtSeeker(activeRideId, bookingId);
      const fresh = await api.getRideById(activeRideId).catch(() => null);
      if (fresh) setRideInfo(fresh);
      else setRideInfo(prev => ({ ...prev, riderReachedSeeker: true }));
      DeviceEventEmitter.emit('ACTIVE_TRIP_UPDATED', { rideId: activeRideId });
      RNAlert.alert(
        '📍 Arrived at Seeker',
        'Arrival confirmed! The buddy can now complete their safety checklist.'
      );
    } catch (err) {
      RNAlert.alert('Error', err.message || 'Failed to update arrival status');
    } finally {
      setActionLoading(false);
    }
  };

  const handlePickedUpSeeker = async (bookingId, seekerUsn = 'Buddy') => {
    if (!bookingId) return;
    setActionLoading(true);
    try {
      await api.updateBookingStop(bookingId, 'pickup');
      const fresh = await api.getRideById(activeRideId).catch(() => null);
      if (fresh) setRideInfo(fresh);
      else setRideInfo(prev => ({ ...prev, status: 'in-progress' }));
      DeviceEventEmitter.emit('ACTIVE_TRIP_UPDATED', { rideId: activeRideId });
      RNAlert.alert('✓ Picked Up', `${seekerUsn} marked as picked up.`);
    } catch (err) {
      RNAlert.alert('Error', err.message || 'Failed to mark seeker picked up');
    } finally {
      setActionLoading(false);
    }
  };

  // Read persisted rating state on mount (check both @has_rated_ride_ and @has_rated_ keys)
  useEffect(() => {
    if (!activeRideId) return;
    Promise.all([
      AsyncStorage.getItem(`@has_rated_ride_${activeRideId}`),
      AsyncStorage.getItem(`@has_rated_${activeRideId}`),
    ]).then(([v1, v2]) => {
      if (v1 === 'true' || v2 === 'true') {
        promptedRatingRideRef.current = activeRideId;
        setHasRated(true);
        setShowRatingModal(false);
      }
    }).catch(() => {});
  }, [activeRideId]);

  const openDirectionsInGoogleMaps = () => {
    // Only provider gets external driving directions; seeker uses in-app live tracking
    if (!isDriver) return;

    const extractPt = (pt) => {
      if (!pt) return null;
      let lat = pt.lat ?? pt.latitude;
      let lng = pt.lng ?? pt.longitude;
      if ((lat == null || lng == null) && Array.isArray(pt.coordinates) && pt.coordinates.length >= 2) {
        const c0 = parseFloat(pt.coordinates[0]);
        const c1 = parseFloat(pt.coordinates[1]);
        if (c0 > 50 && c1 < 40) {
          lng = c0; lat = c1;
        } else if (c1 > 50 && c0 < 40) {
          lat = c0; lng = c1;
        } else {
          lng = c0; lat = c1;
        }
      }
      if (lat != null && lng != null && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
        const nLat = Number(lat);
        const nLng = Number(lng);
        const finalLat = nLat > 50 && nLng < 40 ? nLng : nLat;
        const finalLng = nLat > 50 && nLng < 40 ? nLat : nLng;
        if (Math.abs(finalLat) > 0.01 || Math.abs(finalLng) > 0.01) {
          return { lat: finalLat, lng: finalLng, address: pt.address || pt.name || '' };
        }
      }
      const addr = (typeof pt === 'string' ? pt : (pt.address || pt.name || pt.label || '')).trim();
      return addr ? { address: addr } : null;
    };

    const isMatch = (a, b) => {
      if (!a || !b) return false;
      if (a.lat != null && b.lat != null && a.lng != null && b.lng != null) {
        const distKm = haversineDistKm(a.lat, a.lng, b.lat, b.lng);
        if (Number.isFinite(distKm) && distKm <= 0.5) return true;
        if (Math.abs(a.lat - b.lat) < 0.005 && Math.abs(a.lng - b.lng) < 0.005) return true;
      }
      const aStr = (a.address || (typeof a === 'string' ? a : '')).trim().toLowerCase();
      const bStr = (b.address || (typeof b === 'string' ? b : '')).trim().toLowerCase();
      if (aStr && bStr) {
        if (aStr === bStr || aStr.includes(bStr) || bStr.includes(aStr)) return true;
        const collegeSlugs = ['rnsit', 'rvce', 'bmsce', 'msrit', 'pesu', 'dsce', 'jssate', 'sjce', 'nie'];
        if (collegeSlugs.some(slug => aStr.includes(slug) && bStr.includes(slug))) return true;
      }
      return false;
    };

    // Guard against bogus / corrupted coordinates far from the provider route (> 200 km)
    const isSaneCoordinate = (pt, anchor) => {
      if (!pt || pt.lat == null || pt.lng == null) return false;
      if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lng)) return false;
      if (Math.abs(pt.lat) < 0.01 && Math.abs(pt.lng) < 0.01) return false;
      if (anchor && anchor.lat != null && anchor.lng != null) {
        const dist = haversineDistKm(pt.lat, pt.lng, anchor.lat, anchor.lng);
        if (Number.isFinite(dist) && dist > 200) return false;
      }
      return true;
    };

    // Provider origin: Current live GPS if available, else ride start pickup
    const liveOrigin = (userLat && userLng)
      ? { lat: Number(userLat), lng: Number(userLng) }
      : (effectiveDriverCoords?.latitude && effectiveDriverCoords?.longitude
          ? { lat: Number(effectiveDriverCoords.latitude), lng: Number(effectiveDriverCoords.longitude) }
          : null);
    const origin = liveOrigin ||
      extractPt(rideInfo?.pickup) ||
      (pickupCoords ? { lat: pickupCoords.latitude, lng: pickupCoords.longitude } : null);

    // Provider destination: Always use provider's final ride destination with valid coordinates
    const dropPt = extractPt(rideInfo?.drop);
    const destination = (dropPt && dropPt.lat != null && dropPt.lng != null)
      ? { lat: dropPt.lat, lng: dropPt.lng, address: dropPt.address }
      : (dropCoords ? { lat: dropCoords.latitude, lng: dropCoords.longitude, address: rideInfo?.drop?.address || '' } : null) ||
        (rideInfo?.drop?.address ? { address: rideInfo.drop.address } : null);

    const anchorPt = (destination && destination.lat != null) ? destination : origin;
    const acceptedSeekers = (rideInfo?.passengers || []).filter(p => p.status === 'accepted');

    // 1. Gather ALL distinct waiting seeker pickup points with valid coordinates
    const pickupWaypoints = [];
    for (const p of acceptedSeekers) {
      if (p.stopStatus === 'picked_up' || p.stopStatus === 'dropped') continue;
      const loc = extractPt(p.pickupLocation || p.pickup || p.seeker?.pickupLocation);
      if (!isSaneCoordinate(loc, anchorPt)) continue;
      if (isMatch(loc, destination)) continue;
      if (pickupWaypoints.some(existing => isMatch(existing, loc))) continue;
      pickupWaypoints.push(loc);
    }

    // 2. Gather distinct off-campus seeker drop points that genuinely differ from provider's destination
    const dropWaypoints = [];
    for (const p of acceptedSeekers) {
      if (p.stopStatus === 'dropped') continue;
      const loc = extractPt(p.dropLocation || p.drop || p.seeker?.dropLocation);
      if (!isSaneCoordinate(loc, anchorPt)) continue;
      if (isMatch(loc, destination)) continue;
      if (pickupWaypoints.some(existing => isMatch(existing, loc))) continue;
      if (dropWaypoints.some(existing => isMatch(existing, loc))) continue;
      dropWaypoints.push(loc);
    }

    // Common route in Google Maps: Origin -> Seeker Pickups -> Distinct Seeker Drops -> Final Destination
    const orderedWaypoints = [...pickupWaypoints, ...dropWaypoints];

    openGoogleMaps({
      origin,
      destination,
      waypoints: orderedWaypoints,
      travelmode: 'driving',
    });
  };

  const openExternalNavigation = (destLat, destLng, label = 'Destination') => {
    openDirectionsInGoogleMaps();
  };

  const getCleanBuddyName = (rawUsn, fallback) => {
    if (!rawUsn || rawUsn.toUpperCase() === 'STUDENT') return fallback || 'Buddy';
    const last3 = rawUsn.length > 3 ? rawUsn.slice(-3).toUpperCase() : rawUsn.toUpperCase();
    return `Buddy (${last3})`;
  };

  const buildTrackingRatingQueue = useCallback(() => {
    const list = [];
    if (isDriver) {
      const accepted = (rideInfo?.passengers || []).filter(p => !p.status || p.status === 'accepted');
      accepted.forEach((p, idx) => {
        const sid = p?.seeker?._id || p?.seeker?.id || p?.seeker;
        if (!sid) return;
        const cleanUsn = getCleanBuddyName(p?.seeker?.usn, `Buddy ${idx + 1}`);
        list.push({
          id: String(sid),
          name: accepted.length > 1 ? `Seeker ${idx + 1} (${cleanUsn})` : cleanUsn,
        });
      });
    } else {
      const pid = rideInfo?.providerId?._id || rideInfo?.providerId?.id || rideInfo?.providerId;
      if (pid) {
        list.push({
          id: String(pid),
          name: getCleanBuddyName(rideInfo?.providerId?.usn, 'your Rider'),
        });
      }
    }
    return list;
  }, [isDriver, rideInfo]);

  useEffect(() => {
    if (
      rideInfo?.status === 'completed' &&
      ratingQueue.length === 0 &&
      !hasRated &&
      !showRatingModal &&
      activeRideId &&
      promptedRatingRideRef.current !== activeRideId
    ) {
      const q = buildTrackingRatingQueue();
      if (q.length > 0) {
        Promise.all([
          AsyncStorage.getItem(`@has_rated_ride_${activeRideId}`),
          AsyncStorage.getItem(`@has_rated_${activeRideId}`),
        ]).then(([v1, v2]) => {
          if (v1 === 'true' || v2 === 'true') {
            promptedRatingRideRef.current = activeRideId;
            setHasRated(true);
          } else {
            promptedRatingRideRef.current = activeRideId;
            setRatingQueue(q);
            setRatingStars(5);
            setShowRatingModal(true);
          }
        }).catch(() => {
          promptedRatingRideRef.current = activeRideId;
          setRatingQueue(q);
          setRatingStars(5);
          setShowRatingModal(true);
        });
      }
    }
  }, [rideInfo?.status, hasRated, showRatingModal, ratingQueue.length, activeRideId, buildTrackingRatingQueue]);

  const currentReviewee = ratingQueue[0] || null;
  const targetRevieweeId = currentReviewee?.id || (isDriver
    ? (rideInfo?.passengers?.[0]?.seeker?._id || rideInfo?.passengers?.[0]?.seeker?.id || rideInfo?.passengers?.[0]?.seeker)
    : (rideInfo?.providerId?._id || rideInfo?.providerId?.id || rideInfo?.providerId));

  const targetRevieweeName = currentReviewee?.name || (isDriver
    ? getCleanBuddyName(rideInfo?.passengers?.[0]?.seeker?.usn, 'Buddy')
    : getCleanBuddyName(rideInfo?.providerId?.usn, 'your Rider'));

  const persistTrackingPromptChoice = async (rideIdStr, targetIdStr, choiceMode) => {
    if (!rideIdStr) return;
    api.markRatingDismissedInSession(rideIdStr, targetIdStr);
    const localKey = `@rating_prompt_${rideIdStr}_${targetIdStr || 'all'}`;
    if (choiceMode === 'skip' || choiceMode === 'submitted') {
      AsyncStorage.setItem(`@rated_target_${rideIdStr}_${targetIdStr || 'all'}`, 'true').catch(() => {});
      AsyncStorage.setItem(localKey, JSON.stringify({ action: 'skip', count: 2 })).catch(() => {});
      if (choiceMode === 'skip' && targetIdStr) {
        api.recordRatingPromptAction({ rideId: rideIdStr, reviewedUser: targetIdStr, action: 'skip' }).catch(() => {});
      }
    } else if (choiceMode === 'later') {
      try {
        const raw = await AsyncStorage.getItem(localKey);
        const prev = raw ? JSON.parse(raw) : null;
        const nextCount = (prev?.count || 0) + 1;
        if (nextCount >= 2) {
          await AsyncStorage.setItem(localKey, JSON.stringify({ action: 'skip', count: nextCount }));
        } else {
          await AsyncStorage.setItem(
            localKey,
            JSON.stringify({ action: 'later', count: 1, snoozedUntil: Date.now() + 24 * 60 * 60 * 1000 })
          );
        }
      } catch {}
      if (targetIdStr) {
        api.recordRatingPromptAction({ rideId: rideIdStr, reviewedUser: targetIdStr, action: 'later' }).catch(() => {});
      }
    }
  };

  const advanceTrackingRatingQueue = (choiceMode = 'later') => {
    const didSubmit = choiceMode === true || choiceMode === 'submitted';
    const resolvedMode = didSubmit ? 'submitted' : (choiceMode === 'skip' ? 'skip' : 'later');
    if (activeRideId) {
      persistTrackingPromptChoice(activeRideId, targetRevieweeId, resolvedMode);
    }
    const remaining = ratingQueue.slice(1);
    if (remaining.length > 0) {
      setRatingQueue(remaining);
      setRatingStars(5);
      setShowRatingModal(true);
    } else {
      if (activeRideId) {
        promptedRatingRideRef.current = activeRideId;
        if (resolvedMode === 'submitted' || resolvedMode === 'skip') {
          AsyncStorage.setItem(`@has_rated_ride_${activeRideId}`, 'true').catch(() => {});
          AsyncStorage.setItem(`@has_rated_${activeRideId}`, 'true').catch(() => {});
        }
      }
      setHasRated(true);
      setRatingQueue([]);
      setShowRatingModal(false);
      navigation.navigate('Home');
    }
  };

  const handleSubmitRating = async (starsToSubmit) => {
    const stars = Number(starsToSubmit ?? ratingStars) || 0;
    if (stars < 1) {
      RNAlert.alert('Select Rating', 'Please tap at least 1 star before submitting.');
      return;
    }
    setSubmittingRating(true);
    let submittedOk = false;
    try {
      if (targetRevieweeId && activeRideId) {
        await api.submitRating({
          rideId: activeRideId,
          reviewedUser: targetRevieweeId,
          rating: stars,
        });
        submittedOk = true;
      }
    } catch (e) {
      if (e?.status === 409 || /already rated/i.test(String(e?.message || ''))) {
        submittedOk = true;
      } else {
        console.log('Rating submit error:', e.message);
      }
    } finally {
      setSubmittingRating(false);
      advanceTrackingRatingQueue(submittedOk ? 'submitted' : 'later');
    }
  };

  const handleLaterRating = () => {
    advanceTrackingRatingQueue('later');
  };

  const handleSkipRating = () => {
    advanceTrackingRatingQueue('skip');
  };

  const handleCompleteRide = () => {
    RNAlert.alert(
      '🏁 Finish & Complete Ride',
      'Are you sure you want to end this ride? All buddies will be marked as reached destination.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Complete Ride',
          onPress: async () => {
            setActionLoading(true);
            try {
              await api.completeRide(activeRideId);
              const q = buildTrackingRatingQueue();
              promptedRatingRideRef.current = activeRideId;
              setRideInfo(prev => ({ ...prev, status: 'completed' }));
              DeviceEventEmitter.emit('ACTIVE_TRIP_UPDATED', { rideId: activeRideId });
              if (q.length > 0) {
                setRatingQueue(q);
                setRatingStars(5);
                setShowRatingModal(true);
              } else {
                AsyncStorage.setItem(`@has_rated_ride_${activeRideId}`, 'true').catch(() => {});
                AsyncStorage.setItem(`@has_rated_${activeRideId}`, 'true').catch(() => {});
                setHasRated(true);
                navigation.navigate('Home');
              }
            } catch (err) {
              RNAlert.alert('Error', err.message || 'Failed to complete ride');
            } finally {
              setActionLoading(false);
            }
          }
        }
      ]
    );
  };

  const handleCancelRide = () => {
    RNAlert.alert(
      'Cancel Ride',
      'Are you sure you want to cancel this ride? All buddy bookings will be cancelled.',
      [
        { text: 'Keep Ride', style: 'cancel' },
        {
          text: 'Cancel Ride',
          style: 'destructive',
          onPress: async () => {
            setActionLoading(true);
            try {
              await api.cancelRide(activeRideId, 'Cancelled by provider');
              RNAlert.alert('Ride Cancelled', 'The ride has been cancelled.', [
                { text: 'OK', onPress: () => navigation.navigate('Home') }
              ]);
            } catch (err) {
              RNAlert.alert('Error', err.message || 'Failed to cancel ride');
            } finally {
              setActionLoading(false);
            }
          }
        }
      ]
    );
  };

  const handleCancelBooking = () => {
    setShowCancelModal(true);
  };

  const confirmCancelBookingWithReason = async (finalReason) => {
    setActionLoading(true);
    try {
      const myBookings = await api.getMyBookings().catch(() => []);
      const currentBooking = (Array.isArray(myBookings) ? myBookings : []).find(
        b => (b.rideId?._id || b.rideId) === activeRideId && b.status !== 'cancelled'
      );
      if (currentBooking) {
        await api.cancelBooking(currentBooking._id, finalReason);
      }
      setShowCancelModal(false);
      RNAlert.alert('Booking Cancelled', 'Your booking has been cancelled.', [
        { text: 'OK', onPress: () => navigation.navigate('Home') }
      ]);
    } catch (err) {
      RNAlert.alert('Error', err.message || 'Failed to cancel booking');
    } finally {
      setActionLoading(false);
    }
  };

  const isTripToDestination = rideInfo?.status === 'in-progress' || rideInfo?.status === 'completed';

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: isDark ? colors.bg : '#F4F7FA' }]} edges={['top']}>
      <TopHeader title="HOGO Track" subtitle="Live Route & Navigation" showBack={true} />

      {lookingUp || loading ? (
        <View style={styles.centerContainer}>
          <ActivityIndicator color={colors.accent} size="large" />
          <Text style={styles.loadingText}>Checking active ride & route...</Text>
        </View>
      ) : !activeRideId || !rideInfo ? (
        <View style={[styles.emptyContainer, { backgroundColor: isDark ? colors.bg : '#F4F7FA' }]}>
          <EmptyState
            icon="📍"
            title="No Active Ride to Track"
            subtitle="When you start or book a ride, your live route, GPS location, and ETA will show here in real time."
            action={() => navigation.navigate('SearchRides')}
            actionLabel="Find a Ride →"
          />
        </View>
      ) : (
        <ScrollView
        style={{ flex: 1, backgroundColor: isDark ? colors.bg : '#F4F7FA' }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              if (activeRideId) {
                setRefreshing(true);
                try {
                  const d = await api.getRideById(activeRideId);
                  if (d) setRideInfo(d);
                } catch (_) {}
                finally {
                  setRefreshing(false);
                }
              }
            }}
            tintColor={colors.accent}
          />
        }
      >
          {/* If ride is completed or cancelled, show clean summary card (no live map, elapsed timers, or active controls) */}
          {(rideInfo.status === 'completed' || rideInfo.status === 'cancelled') ? (
            <View style={[styles.terminalStatusCard, { backgroundColor: isDark ? '#142536' : '#FFFFFF', borderColor: isDark ? '#223A54' : '#e2e8f0' }]}>
              <Text style={{ fontSize: 44, marginBottom: 10, textAlign: 'center' }}>
                {rideInfo.status === 'completed' ? '🏁' : '🔴'}
              </Text>
              <Text style={[styles.terminalStatusTitle, { color: isDark ? '#F8FAFC' : '#102A43' }]}>
                {rideInfo.status === 'completed' ? 'Ride Completed' : 'Ride Cancelled'}
              </Text>
              <Text style={[styles.terminalStatusSub, { color: isDark ? colors.text2 : '#475569' }]}>
                {rideInfo.status === 'completed'
                  ? 'This campus ride has ended successfully. Thank you for commuting together!'
                  : (rideInfo.cancelReason ? `Ride was cancelled: ${rideInfo.cancelReason}` : 'This ride was cancelled.')}
              </Text>

              <View style={[styles.terminalRouteBox, { backgroundColor: isDark ? '#1B3047' : '#f1f5f9', borderColor: isDark ? '#26344d' : '#cbd5e1' }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <Text style={{ fontSize: 13 }}>🟢</Text>
                  <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 13, fontWeight: '700', flex: 1 }} numberOfLines={1}>
                    {rideInfo.pickup?.name || rideInfo.pickup?.address || 'Pickup'}
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={{ fontSize: 13 }}>🔴</Text>
                  <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 13, fontWeight: '700', flex: 1 }} numberOfLines={1}>
                    {rideInfo.drop?.name || rideInfo.drop?.address || 'Drop Destination'}
                  </Text>
                </View>
              </View>

              <View style={{ width: '100%', marginTop: 18 }}>
                <Btn label="← Return to Dashboard" onPress={() => navigation.navigate('Home')} />
              </View>
            </View>
          ) : (
            <>
          {/* Interactive Route Map with Eye-Catching Points — Always Shown in Track Ride */}
          <View style={[styles.radarCard, { backgroundColor: isDark ? colors.surface : '#ffffff', borderColor: isDark ? colors.border : '#cbd5e1' }]}>
            {/* Directions ↗ Button to Google Maps — strictly for Provider/Driver */}
            {isDriver && (
              <TouchableOpacity
                onPress={openDirectionsInGoogleMaps}
                style={{
                  backgroundColor: colors.accent,
                  borderRadius: radius.md,
                  paddingVertical: 12,
                  paddingHorizontal: 16,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  marginBottom: 12,
                }}
                activeOpacity={0.85}
              >
                <Text style={{ fontSize: 16 }}>🧭</Text>
                <Text style={{ color: '#000000', fontSize: 14, fontWeight: '800' }}>
                  Directions ↗
                </Text>
              </TouchableOpacity>
            )}

            <View style={styles.radarHeader}>
              <View style={[styles.livePulseDot, !isTripToDestination && { backgroundColor: colors.accent }]} />
              <Text style={styles.radarTitle}>
                {isTripToDestination
                  ? '🛰️ LIVE GPS TRACKING ACTIVE'
                  : (rideInfo?.riderReachedSeeker ? '🟢 AT BUDDY PICKUP' : '🗺️ EN ROUTE TO SEEKER PICKUP')}
              </Text>
              <View style={[styles.timerBadge, !isTripToDestination && { backgroundColor: 'rgba(0, 168, 150,0.15)', borderColor: colors.accent }]}>
                <Text style={[styles.timerText, !isTripToDestination && { color: colors.accent }]}>
                  {isTripToDestination ? fmt(elapsed) : (rideInfo?.riderReachedSeeker ? 'CHECKLIST' : 'LEG 1')}
                </Text>
              </View>
            </View>

            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, marginTop: 4 }}>
              <Text style={{ color: colors.text2, fontSize: 11, fontWeight: '700', letterSpacing: 0.5 }}>
                {isTripToDestination
                  ? (isMapExpanded ? '🗺️ DESTINATION ROUTE (FULL)' : '🗺️ ROUTE TO FINAL DESTINATION')
                  : (isMapExpanded ? '🗺️ ROUTE TO SEEKER (FULL)' : '🗺️ ROUTE TO BUDDY PICKUP')}
              </Text>
              <TouchableOpacity
                onPress={() => setIsMapExpanded(e => !e)}
                style={styles.expandMapBtn}
                activeOpacity={0.8}
              >
                <Text style={styles.expandMapBtnText}>
                  {isMapExpanded ? '↙ Standard View' : '⛶ Enlarge Map'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Interactive Native MapLibre + OSM Map (Rapido-style pickup view for seekers before pickup) */}
            {(() => {
              const mb = rideInfo?.myBooking || null;
              const mbArrived = Boolean(mb ? mb.riderArrived : rideInfo?.riderReachedSeeker);
              const mbPickedUp = Boolean(
                isDriver ||
                rideInfo?.status === 'completed' ||
                (mb && (mb.stopStatus === 'picked_up' || mb.stopStatus === 'dropped'))
              );
              const etaDisplay = leg1Duration || fallbackLeg1Stats.etaText || '~3 min';
              const distDisplay = leg1Distance || fallbackLeg1Stats.distText;
              return (
                <>
                  {!isDriver && !mbPickedUp && (
                    <View
                      style={{
                        backgroundColor: mbArrived ? 'rgba(0, 168, 150, 0.14)' : 'rgba(0, 229, 255, 0.12)',
                        borderWidth: 1,
                        borderColor: mbArrived ? '#007F73' : '#00E5FF',
                        borderRadius: radius.md,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        marginBottom: 10,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: mbArrived ? '#007F73' : '#00E5FF', fontSize: 12.5, fontWeight: '800' }}>
                          {mbArrived ? '🟢 Provider Reached Your Pickup' : `🛵 Arriving in ${etaDisplay}`}
                        </Text>
                        <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 11, marginTop: 2 }}>
                          {mbArrived
                            ? 'Meet your buddy and finish safety checklist to start trip'
                            : `Showing live route from provider to your pickup${distDisplay ? ` (${distDisplay})` : ''}`}
                        </Text>
                      </View>
                      {!mbArrived && (
                        <View style={{ backgroundColor: '#00E5FF', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 }}>
                          <Text style={{ color: '#0B1623', fontSize: 11, fontWeight: '900' }}>{etaDisplay}</Text>
                        </View>
                      )}
                    </View>
                  )}

                  <LiveMapView
                    pickup={isDriver && mapExtraPickups.length > 0 ? null : mapPickupProp}
                    drop={mbPickedUp ? mapDropProp : null}
                    dropBadgeLabel={isDriver ? 'DESTINATION' : 'DROP'}
                    driverLocation={mapDriverProp}
                    followDriver={followDriver}
                    onFollowChange={setFollowDriver}
                    locationBlocked={locationBlocked}
                    onRecenter={async () => {
                      const granted = await requestDeviceLocationAccess(true);
                      if (!granted) return;
                      try {
                        const pos = await Location.getCurrentPositionAsync({
                          accuracy: Location.Accuracy.High,
                        }).catch(() => Location.getLastKnownPositionAsync().catch(() => null));
                        if (pos?.coords) {
                          setUserLat(pos.coords.latitude);
                          setUserLng(pos.coords.longitude);
                          setLocationBlocked(false);
                          setLocationMessage('');
                          if (isDriver && activeRideId) {
                            api.updateLocation(activeRideId, {
                              lat: pos.coords.latitude,
                              lng: pos.coords.longitude,
                            }).catch(() => {});
                          }
                        }
                      } catch {}
                    }}
                    driverStale={driverStale}
                    extraPickups={mbPickedUp ? mapExtraPickups : []}
                    extraDrops={mbPickedUp ? mapExtraDrops : []}
                    coordinates={mbPickedUp ? routeCoordinates : []}
                    leg1Coordinates={leg1Coords}
                    leg2Coordinates={mbPickedUp ? leg2Coords : []}
                    height={isMapExpanded ? 460 : 320}
                    style={{ marginBottom: 12 }}
                  />
                </>
              );
            })()}
            {routeUnavailable && (
              <Text style={{ color: colors.text3, fontSize: 11, textAlign: 'center', marginBottom: 8 }}>
                Route preview unavailable (OSRM unreachable or no road route). Showing exact location markers.
              </Text>
            )}

            {/* Visual Route Path: Provider -> Seeker Pickup(s) -> Drop Destination */}
            {(() => {
              const myBooking = rideInfo?.myBooking || null;
              const myArrived = Boolean(isDriver ? rideInfo?.riderReachedSeeker : (myBooking ? myBooking.riderArrived : rideInfo?.riderReachedSeeker));
              const myChecklistDone = Boolean(isDriver ? rideInfo?.seekerChecklistCompleted : (myBooking ? myBooking.checklistCompleted : rideInfo?.seekerChecklistCompleted));
              const myPickedUp = Boolean(myBooking && (myBooking.stopStatus === 'picked_up' || myBooking.stopStatus === 'dropped'));
              const seekerLegLive = isDriver ? isTripToDestination : (rideInfo?.status === 'completed' || myPickedUp);
              const nextWaitingDriver = acceptedPassengers.find(p => (p.stopStatus || 'waiting') === 'waiting') || null;
              const driverPickupsText = mapExtraPickups.length > 1
                ? mapExtraPickups.map((p, idx) => `${idx + 1}. ${p.usn}: ${p.address || 'Pickup'}`).join('  →  ')
                : driverSeekerPickupAddress;

              return (
                <>
            <View style={styles.routeDiagram}>
              {/* Node 1: Provider Position / Start Location */}
              <View style={styles.routeNode}>
                <View style={[styles.nodeIcon, { backgroundColor: '#00E5FF22', borderColor: '#00E5FF' }]}>
                  <Text style={{ fontSize: 16 }}>🚗</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.nodeLabel, { color: '#00E5FF' }]}>1. START / PROVIDER LOCATION</Text>
                  <Text style={[styles.nodeAddress, { color: isDark ? '#F8FAFC' : '#102A43' }]} numberOfLines={2}>
                    {isDriver
                      ? (userLat && userLng ? 'Your Live GPS Location' : (rideInfo?.pickup?.address || 'Tap Enable Location above'))
                      : `🪪 USN: ${getDisplayUSN(rideInfo?.providerId || rideInfo?.providerUsn, 'Buddy')} (${seekerLegLive ? 'Trip in Progress' : 'En Route to Pickup'})`}
                  </Text>
                </View>
              </View>

              {/* Leg 1 connector: Provider to Pickup(s) */}
              <View style={styles.nodeConnector}>
                <View style={[styles.connectorLine, { borderColor: '#00E5FF', borderStyle: seekerLegLive ? 'solid' : 'dashed' }]} />
                <View style={[styles.liveCarBadge, { borderColor: '#00E5FF' }]}>
                  <Text style={{ fontSize: 11 }}>{myArrived || myPickedUp ? '✅' : '➡️'}</Text>
                  <Text style={[styles.liveCarText, { color: '#00E5FF' }]}>
                    {seekerLegLive
                      ? (isDriver ? 'Picked Up ✅' : 'Trip Live ✅')
                      : (myArrived ? 'Arrived at Pickup 🟢' : (leg1Duration ? `To Pickup (${leg1Duration})` : 'Heading to Pickup'))}
                  </Text>
                </View>
              </View>

              {/* Node 2: Seeker Pickup Point(s) — displayed vertically one below the other */}
              <View style={styles.routeNode}>
                <View style={[styles.nodeIcon, { backgroundColor: colors.green + '22', borderColor: colors.green }]}>
                  <Text style={{ fontSize: 16 }}>🟢</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.nodeLabel, { color: isDark ? colors.text2 : '#475569' }]}>
                    {isDriver
                      ? (acceptedPassengers.length > 1 ? `2. SEEKER PICKUP POINTS (${acceptedPassengers.length})` : '2. SEEKER PICKUP POINT')
                      : '2. YOUR PICKUP POINT'}
                  </Text>
                  {isDriver && acceptedPassengers.length > 0 ? (
                    <View style={{ gap: 6, marginTop: 4 }}>
                      {acceptedPassengers.map((p, idx) => {
                        const pUsn = getDisplayUSN(p.seeker, `Seeker ${idx + 1}`);
                        const pAddr = p.pickupLocation?.address || p.seeker?.pickupLocation?.address || p.pickupAddress || rideInfo?.pickup?.address || 'Pickup Location';
                        return (
                          <View
                            key={p.bookingId || idx}
                            style={{
                              backgroundColor: isDark ? 'rgba(255,255,255,0.04)' : '#F4F7FA',
                              borderWidth: 1,
                              borderColor: isDark ? colors.border : '#D1DCE8',
                              borderRadius: radius.sm,
                              paddingHorizontal: 8,
                              paddingVertical: 6,
                            }}
                          >
                            <Text style={{ color: '#007F73', fontSize: 11, fontWeight: '800' }}>
                              {idx + 1}. USN: {pUsn}
                            </Text>
                            <Text style={[styles.nodeAddress, { color: isDark ? '#F8FAFC' : '#102A43', marginTop: 2 }]} numberOfLines={2}>
                              📍 {pAddr}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  ) : (
                    <Text style={[styles.nodeAddress, { color: isDark ? '#F8FAFC' : '#102A43' }]} numberOfLines={2}>
                      {isDriver
                        ? driverSeekerPickupAddress
                        : (myBooking?.pickup?.address || rideInfo?.pickup?.address || 'Your Pickup Location')}
                    </Text>
                  )}
                </View>
              </View>

              {/* Leg 2 connector: Pickup to Destination */}
              <View style={styles.nodeConnector}>
                <View style={[styles.connectorLine, !seekerLegLive && { borderColor: isDark ? 'rgba(255,255,255,0.15)' : '#cbd5e1', borderStyle: 'dotted' }]} />
                <View style={[styles.liveCarBadge, !seekerLegLive && { borderColor: isDark ? 'rgba(255,255,255,0.2)' : '#cbd5e1' }]}>
                  <Text style={{ fontSize: 11 }}>{seekerLegLive ? '🏁' : '🔒'}</Text>
                  <Text style={[styles.liveCarText, !seekerLegLive && { color: colors.text3 }]}>
                    {seekerLegLive
                      ? (leg2Duration ? `To Destination (${leg2Duration})` : 'In Transit')
                      : 'Route unlocks after pickup'}
                  </Text>
                </View>
              </View>

              {/* Node 3: Drop-off Destination */}
              <View style={[styles.routeNode, !seekerLegLive && { opacity: 0.65 }]}>
                <View style={[styles.nodeIcon, { backgroundColor: colors.accent + '22', borderColor: seekerLegLive ? colors.accent : colors.text3 }]}>
                  <Text style={{ fontSize: 16 }}>🏁</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.nodeLabel, { color: isDark ? colors.text2 : '#475569' }]}>
                    {isDriver ? '3. FINAL DESTINATION' : '3. YOUR DROP-OFF POINT'}
                  </Text>
                  <Text style={[styles.nodeAddress, { color: isDark ? '#F8FAFC' : '#102A43' }]} numberOfLines={2}>
                    {isDriver
                      ? (rideInfo?.drop?.address || 'Destination')
                      : (myBooking?.drop?.address || rideInfo?.drop?.address || 'Your Drop Destination')}
                  </Text>
                </View>
              </View>
            </View>

            {/* GPS Telemetry Bar */}
            <View style={[styles.telemetryBar, { backgroundColor: isDark ? '#1B3047' : '#f1f5f9', borderColor: isDark ? '#26344d' : '#cbd5e1' }]}>
              <View style={styles.telemetryItem}>
                <Text style={styles.telemetryLabel}>TO PICKUP</Text>
                <Text style={[styles.telemetryVal, { color: '#00E5FF' }]}>
                  {myArrived || myPickedUp ? 'Reached 🟢' : (leg1Duration || fallbackLeg1Stats.etaText || leg1Distance || fallbackLeg1Stats.distText || 'Approaching')}
                </Text>
              </View>
              <View style={styles.telemetryDivider} />
              <View style={styles.telemetryItem}>
                <Text style={styles.telemetryLabel}>TO DESTINATION</Text>
                <Text style={[styles.telemetryVal, { color: colors.accent }]}>
                  {seekerLegLive ? (leg2Duration || leg2Distance || routeDuration || 'En Route') : 'After pickup'}
                </Text>
              </View>
              <View style={styles.telemetryDivider} />
              <View style={styles.telemetryItem}>
                <Text style={styles.telemetryLabel}>STATUS</Text>
                <Text
                  style={[styles.telemetryVal, { color: seekerLegLive ? colors.green : colors.accent, fontSize: 11.5 }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit={true}
                  minimumFontScale={0.75}
                >
                  {seekerLegLive ? 'TRIP LIVE' : (myArrived ? 'AT PICKUP' : 'APPROACHING')}
                </Text>
              </View>
            </View>
                </>
              );
            })()}
          </View>

          {(() => {
            const myBooking = rideInfo?.myBooking || null;
            const myArrived = Boolean(isDriver ? rideInfo?.riderReachedSeeker : (myBooking ? myBooking.riderArrived : rideInfo?.riderReachedSeeker));
            const myChecklistDone = Boolean(isDriver ? rideInfo?.seekerChecklistCompleted : (myBooking ? myBooking.checklistCompleted : rideInfo?.seekerChecklistCompleted));
            const myPickedUp = Boolean(myBooking && (myBooking.stopStatus === 'picked_up' || myBooking.stopStatus === 'dropped'));
            const nextWaitingDriver = acceptedPassengers.find(p => (p.stopStatus || 'waiting') === 'waiting') || null;
            return (
              <>
          {/* Provider Step-by-Step Seeker Pickup & Completion Controls (no separate Start Ride) */}
          {isDriver && rideInfo?.status !== 'completed' && rideInfo?.status !== 'cancelled' && (
            <View style={[styles.preDepartureNoticeBox, { backgroundColor: isDark ? colors.surface : '#ffffff', borderColor: isDark ? colors.border : '#cbd5e1', gap: 10 }]}>
              <Text style={{ color: colors.accent, fontSize: 11.5, fontWeight: '800', letterSpacing: 0.8 }}>
                🚗 PROVIDER TRIP CONTROLS
              </Text>
              {acceptedPassengers.length === 0 ? (
                <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 12.5 }}>
                  Waiting for a seeker request to be accepted before pickups begin.
                </Text>
              ) : (
                <>
                  {acceptedPassengers.map((p, idx) => {
                    const usn = getDisplayUSN(p.seeker, `Seeker ${idx + 1}`);
                    const picked = p.stopStatus === 'picked_up' || p.stopStatus === 'dropped';
                    return (
                      <View
                        key={p.bookingId || idx}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          backgroundColor: isDark ? '#1B3047' : '#F4F7FA',
                          borderRadius: radius.md,
                          paddingHorizontal: 10,
                          paddingVertical: 8,
                          borderWidth: 1,
                          borderColor: picked ? colors.green + '55' : (isDark ? '#26344d' : '#cbd5e1'),
                        }}
                      >
                        <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 12.5, fontWeight: '700' }}>
                          {idx + 1}. USN: {usn}
                        </Text>
                        <Text style={{ color: picked ? colors.green : (p.checklistCompleted ? colors.accent : '#38bdf8'), fontSize: 11.5, fontWeight: '800' }}>
                          {picked ? '✓ Picked Up' : (p.checklistCompleted ? 'Checklist Done' : (p.riderArrived ? 'At Pickup' : 'Waiting'))}
                        </Text>
                      </View>
                    );
                  })}

                  {nextWaitingDriver ? (() => {
                    const nextIdx = acceptedPassengers.indexOf(nextWaitingDriver) + 1;
                    const nextUsn = getDisplayUSN(nextWaitingDriver.seeker, `Seeker ${nextIdx}`);
                    if (!nextWaitingDriver.riderArrived) {
                      return (
                        <TouchableOpacity
                          style={[styles.completeRideBtn, { backgroundColor: '#0284c7' }]}
                          onPress={() => handleArrivedAtSeeker(nextWaitingDriver.bookingId)}
                          disabled={actionLoading}
                          activeOpacity={0.85}
                        >
                          <Text style={[styles.completeRideBtnText, { color: '#ffffff' }]}>
                            📍 Arrived at Seeker {nextIdx} (USN: {nextUsn})
                          </Text>
                        </TouchableOpacity>
                      );
                    }
                    if (!nextWaitingDriver.checklistCompleted) {
                      return (
                        <View style={{ backgroundColor: 'rgba(0, 168, 150,0.12)', borderWidth: 1, borderColor: colors.accent, borderRadius: radius.md, padding: 11, alignItems: 'center' }}>
                          <Text style={{ color: colors.accent, fontSize: 12.5, fontWeight: '800' }}>
                            ⏳ Waiting for Seeker {nextIdx} Safety Checklist
                          </Text>
                          <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 11, marginTop: 2, textAlign: 'center' }}>
                            Once USN: {nextUsn} submits their safety checklist, confirm pickup below.
                          </Text>
                        </View>
                      );
                    }
                    return (
                      <TouchableOpacity
                        style={[styles.completeRideBtn, { backgroundColor: colors.accent }]}
                        onPress={() => handlePickedUpSeeker(nextWaitingDriver.bookingId, `Seeker ${nextIdx} (${nextUsn})`)}
                        disabled={actionLoading}
                        activeOpacity={0.85}
                      >
                        <Text style={styles.completeRideBtnText}>
                          ✓ Picked Up Seeker {nextIdx} (USN: {nextUsn})
                        </Text>
                      </TouchableOpacity>
                    );
                  })() : (
                    <TouchableOpacity
                      style={[styles.completeRideBtn, { backgroundColor: colors.green }]}
                      onPress={handleCompleteRide}
                      disabled={actionLoading}
                      activeOpacity={0.85}
                    >
                      <Text style={styles.completeRideBtnText}>🏁 Complete Ride</Text>
                    </TouchableOpacity>
                  )}
                </>
              )}

              <TouchableOpacity
                style={[styles.passengerCancelBtn, { backgroundColor: isDark ? '#141824' : '#fff1f2', borderColor: isDark ? colors.red + '55' : '#fca5a5' }]}
                onPress={handleCancelRide}
                disabled={actionLoading}
              >
                <Text style={styles.passengerCancelText}>❌ Cancel Ride</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Pre-Departure / Pickup Info Card for Seeker */}
          {!isDriver && !myPickedUp && (
            <View style={[styles.preDepartureNoticeBox, { backgroundColor: isDark ? colors.surface : '#ffffff', borderColor: isDark ? colors.border : '#cbd5e1' }]}>
              <Text style={{ fontSize: 24, textAlign: 'center', marginBottom: 6 }}>
                {myArrived ? '📍' : '🚗'}
              </Text>
              <Text style={[styles.preDepartureTitle, { color: isDark ? '#F8FAFC' : '#102A43' }]}>
                {myArrived ? 'Rider at Your Pickup Location' : 'Rider En Route to Your Pickup'}
              </Text>
              <Text style={[styles.preDepartureSub, { color: isDark ? colors.text2 : '#475569' }]}>
                {!myArrived
                  ? `Rider is heading to your pickup point (${myBooking?.pickup?.address || rideInfo?.pickup?.address || 'Pickup'}). Your safety checklist will unlock on arrival.`
                  : (myChecklistDone
                      ? 'Safety checklist verified! Your trip will begin shortly.'
                      : 'Your rider has arrived! Please complete your safety checklist below.')}
              </Text>
            </View>
          )}
                </>
              );
            })()}

          {/* ── DETAILS CARD: SHOW BUDDY DETAILS TO DRIVER, DRIVER DETAILS TO SEEKER (HIDDEN ONCE COMPLETED/CANCELLED) ── */}
          {rideInfo && rideInfo.status !== 'completed' && rideInfo.status !== 'cancelled' && (
            <View style={[styles.driverCard, { backgroundColor: isDark ? 'rgba(0, 168, 150,0.07)' : '#ffffff', borderColor: isDark ? 'rgba(0, 168, 150,0.25)' : '#e2e8f0' }]}>
              {isDriver ? (
                <>
                  <Text style={styles.driverSectionTitle}>👥 ASSIGNED BUDDY DETAILS ({rideInfo.passengers?.length || 0})</Text>
                  {rideInfo.passengers && rideInfo.passengers.length > 0 ? (
                    <View style={{ gap: 10, paddingVertical: 4 }}>
                      {rideInfo.passengers.map((p, pIdx) => (
                        <View key={p.bookingId || pIdx} style={[rideInfo.passengers.length > 1 ? { backgroundColor: isDark ? 'rgba(255,255,255,0.03)' : '#F4F7FA', borderRadius: radius.md, padding: 12, borderWidth: 1, borderColor: isDark ? colors.border : '#D1DCE8' } : { marginBottom: 0 }]}>
                          <View style={styles.driverRow}>
                            <View style={[styles.driverAvatar, { borderColor: colors.green }]}>
                              <Text style={[styles.driverAvatarText, { color: colors.green }]}>
                                🪪
                              </Text>
                            </View>
                            <View style={{ flex: 1 }}>
                              <Text style={[styles.driverName, { color: isDark ? '#F8FAFC' : '#102A43' }]}>🪪 USN: {p.seeker?.usn && p.seeker.usn.toUpperCase() !== 'STUDENT' ? (p.seeker.usn.length > 3 ? p.seeker.usn.slice(-3).toUpperCase() : p.seeker.usn.toUpperCase()) : 'Buddy'}</Text>
                              <Text style={styles.driverVehicleName}>
                                💺 {p.seats || 1} Seat(s) Booked • {p.status?.toUpperCase() || 'CONFIRMED'}
                              </Text>
                            </View>
                          </View>
                          <View style={styles.driverDetailsGrid}>
                            
                            {p.seeker?.phone && p.status === 'accepted' && (
                              <TouchableOpacity
                                style={styles.driverGridItem}
                                onPress={() => Linking.openURL(`tel:${p.seeker.phone}`)}
                                activeOpacity={0.7}
                              >
                                <Text style={styles.driverGridLabel}>PHONE (TAP TO CALL)</Text>
                                <Text style={[styles.driverGridVal, { color: colors.accent, textDecorationLine: 'underline' }]}>
                                  📞 {p.seeker.phone}
                                </Text>
                              </TouchableOpacity>
                            )}
                            {p.seeker?.college && (
                              <View style={styles.driverGridItem}>
                                <Text style={styles.driverGridLabel}>CAMPUS</Text>
                                <Text style={[styles.driverGridVal, { color: isDark ? '#F8FAFC' : '#102A43' }]}>{p.seeker.college}</Text>
                              </View>
                            )}
                            {(p.pickupLocation?.address || p.seeker?.pickupLocation?.address || p.pickupAddress || rideInfo?.pickup?.address) ? (
                              <View style={[styles.driverGridItem, { width: '100%', marginTop: 4 }]}>
                                <Text style={styles.driverGridLabel}>SEEKER PICKUP SPOT</Text>
                                <Text style={[styles.driverGridVal, { color: isDark ? '#F8FAFC' : '#102A43' }]} numberOfLines={2}>
                                  📍 {p.pickupLocation?.address || p.seeker?.pickupLocation?.address || p.pickupAddress || rideInfo?.pickup?.address}
                                </Text>
                              </View>
                            ) : null}
                            {(p.dropLocation?.address || p.seeker?.dropLocation?.address || p.dropAddress || rideInfo?.drop?.address) ? (
                              <View style={[styles.driverGridItem, { width: '100%', marginTop: 4 }]}>
                                <Text style={styles.driverGridLabel}>SEEKER DROP SPOT</Text>
                                <Text style={[styles.driverGridVal, { color: isDark ? '#F8FAFC' : '#102A43' }]} numberOfLines={2}>
                                  🏁 {p.dropLocation?.address || p.seeker?.dropLocation?.address || p.dropAddress || rideInfo?.drop?.address}
                                </Text>
                              </View>
                            ) : null}
                          </View>
                        </View>
                      ))}
                    </View>
                  ) : (
                    <View style={{ paddingVertical: 8 }}>
                      <Text style={{ color: colors.text2, fontSize: 13 }}>
                        Buddy confirmed for this ride.
                      </Text>
                    </View>
                  )}
                </>
              ) : (
                <>
                  <Text style={styles.driverSectionTitle}>🚗 ASSIGNED VEHICLE & RIDER</Text>
                  <View style={styles.driverRow}>
                    <View style={styles.driverAvatar}>
                      <Text style={styles.driverAvatarText}>🪪</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.driverName, { color: isDark ? '#F8FAFC' : '#102A43' }]}>🪪 USN: {getDisplayUSN(rideInfo?.providerId || rideInfo?.providerUsn, 'Buddy')}</Text>
                      <Text style={styles.driverVehicleName}>
                        🚘 {rideInfo?.vehicleName || rideInfo?.providerId?.kycDocuments?.vehicleName || 'Vehicle'} • {(rideInfo?.vehicleType || 'Car').toUpperCase()}
                      </Text>
                    </View>
                    {(rideInfo?.vehicleNumber || rideInfo?.providerId?.kycDocuments?.vehicleNumber || rideInfo?.providerId?.vehicleNumber) ? (
                      <View style={styles.plateContainer}>
                        <Text style={styles.plateText}>
                          {rideInfo?.vehicleNumber || rideInfo?.providerId?.kycDocuments?.vehicleNumber || rideInfo?.providerId?.vehicleNumber}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <View style={styles.driverDetailsGrid}>
                    {rideInfo?.providerId?.usn && rideInfo.providerId.usn.toUpperCase() !== 'STUDENT' && (
                      <View style={styles.driverGridItem}>
                        <Text style={styles.driverGridLabel}>USN</Text>
                        <Text style={[styles.driverGridVal, { color: isDark ? '#F8FAFC' : '#102A43' }]}>{rideInfo.providerId.usn}</Text>
                      </View>
                    )}
                    {rideInfo?.providerId?.phone && (
                      <TouchableOpacity
                        style={styles.driverGridItem}
                        onPress={() => Linking.openURL(`tel:${rideInfo.providerId.phone}`)}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.driverGridLabel}>PHONE (TAP TO CALL)</Text>
                        <Text style={[styles.driverGridVal, { color: colors.accent, textDecorationLine: 'underline' }]}>
                          📞 {rideInfo.providerId.phone}
                        </Text>
                      </TouchableOpacity>
                    )}
                    {rideInfo?.college && (
                      <View style={styles.driverGridItem}>
                        <Text style={[styles.driverGridLabel, { color: isDark ? colors.text3 : '#64748b' }]}>CAMPUS</Text>
                        <Text style={[styles.driverGridVal, { color: isDark ? '#F8FAFC' : '#102A43' }]}>{rideInfo.college}</Text>
                      </View>
                    )}
                  </View>
                </>
              )}
            </View>
          )}

          <Alert message={error} />

          {/* Passenger Checklist & Cancel Booking Option */}
          {!isDriver && (rideInfo?.status === 'active' || rideInfo?.status === 'in-progress') && (
            <View style={{ gap: 10, marginBottom: 12 }}>
              {/* Seeker Fare To Pay Card */}
              <View style={[styles.seekerFareCard, { backgroundColor: isDark ? 'rgba(0, 168, 150, 0.12)' : '#ffffff', borderColor: '#007F73' }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <View>
                    <Text style={styles.seekerFareTag}>💰 FARE TO PAY PROVIDER</Text>
                    <Text style={[styles.seekerFareSub, { color: isDark ? colors.text2 : '#475569' }]}>Direct to driver via UPI or Cash</Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={styles.seekerFareAmount}>₹{rideInfo?.seekerFare || rideInfo?.fare || rideInfo?.costPerSeat || 35}</Text>
                    <Text style={styles.seekerFarePerSeat}>per seat</Text>
                  </View>
                </View>
              </View>

              {(() => {
                const myB = rideInfo?.myBooking || null;
                const myArr = Boolean(myB ? myB.riderArrived : rideInfo?.riderReachedSeeker);
                const myChk = Boolean(myB ? myB.checklistCompleted : rideInfo?.seekerChecklistCompleted);
                const myPicked = myB?.stopStatus === 'picked_up' || myB?.stopStatus === 'dropped';
                if (myPicked) {
                  return (
                    <View style={{ backgroundColor: 'rgba(0, 168, 150,0.12)', borderWidth: 1, borderColor: '#007F73', borderRadius: radius.md, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <Text style={{ fontSize: 20 }}>🚗</Text>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: '#007F73', fontSize: 13, fontWeight: '800' }}>🚀 Trip In Progress</Text>
                        <Text style={{ color: colors.text2, fontSize: 11, marginTop: 2, lineHeight: 15 }}>
                          Live route to your drop-off destination is active above.
                        </Text>
                      </View>
                    </View>
                  );
                }
                if (!myArr) {
                  return (
                    <View style={{ backgroundColor: 'rgba(0,229,255,0.12)', borderWidth: 1, borderColor: '#00E5FF', borderRadius: radius.md, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <Text style={{ fontSize: 20 }}>🚗</Text>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: '#00E5FF', fontSize: 13, fontWeight: '800' }}>Rider Approaching Pickup</Text>
                        <Text style={{ color: colors.text2, fontSize: 11, marginTop: 2, lineHeight: 15 }}>
                          Your rider is on their way. Safety checklist will unlock as soon as your rider arrives at your pickup spot.
                        </Text>
                      </View>
                    </View>
                  );
                }
                if (!myChk) {
                  return null;
                }
                return null;
              })()}

              <TouchableOpacity
                style={[styles.passengerCancelBtn, { backgroundColor: isDark ? '#141824' : '#fff1f2', borderColor: isDark ? colors.red + '55' : '#fca5a5' }]}
                onPress={handleCancelBooking}
                disabled={actionLoading}
              >
                <Text style={styles.passengerCancelText}>Cancel My Booking</Text>
              </TouchableOpacity>
            </View>
          )}
          </>
          )}

          {/* Emergency SOS Button — opens Open with (Call / SMS) only */}
          {rideInfo.status !== 'completed' && rideInfo.status !== 'cancelled' && (
          <View style={{ marginTop: 8, marginBottom: 12 }}>
            <TouchableOpacity
              style={[styles.sosBtn, { paddingVertical: 14, paddingHorizontal: 16 }]}
              onPress={triggerSOS}
              disabled={sosLoading}
              activeOpacity={0.8}
            >
              {sosLoading ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <Text style={[styles.sosBtnText, { fontSize: 13.5, fontWeight: '800', textAlign: 'center' }]}>
                  🆘 SOS Emergency
                </Text>
              )}
            </TouchableOpacity>
          </View>
          )}
        </ScrollView>
      )}

      {/* ── Post-Ride Rating Modal (Provider & Seeker) ── */}
      <Modal
        visible={showRatingModal}
        transparent
        animationType="fade"
        onRequestClose={() => { setShowRatingModal(false); navigation.navigate('Home'); }}
      >
        <View style={styles.ratingBackdrop}>
          <View style={styles.ratingCard}>
            <Text style={{ fontSize: 36, textAlign: 'center', marginBottom: 6 }}>🎉</Text>
            <Text style={styles.ratingTitle}>Trip Finished!</Text>
            <Text style={styles.ratingSub}>
              How was your campus commute with <Text style={{ color: colors.accent, fontWeight: '700' }}>{targetRevieweeName}</Text>?
            </Text>

            <Text style={{ color: colors.text3, fontSize: 12, textAlign: 'center', marginBottom: 10 }}>
              Tap star to add or remove rating (1 to 5)
            </Text>
            {/* Interactive Stars 1 to 5 */}
            <View style={styles.ratingStarRow}>
              {[1, 2, 3, 4, 5].map((star) => (
                <TouchableOpacity
                  key={star}
                  onPress={() => setRatingStars(prev => (prev === star ? Math.max(0, star - 1) : star))}
                  activeOpacity={0.7}
                  style={{
                    alignItems: 'center',
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: radius.md,
                    backgroundColor: star === ratingStars ? 'rgba(0, 168, 150,0.15)' : 'transparent',
                    borderWidth: 1,
                    borderColor: star === ratingStars ? colors.accent : 'transparent',
                  }}
                >
                  <Text style={{ fontSize: 34, color: star <= ratingStars ? colors.accent : '#30363d' }}>
                    {star <= ratingStars ? '★' : '☆'}
                  </Text>
                  <Text style={{ color: star <= ratingStars ? colors.accent : colors.text3, fontSize: 11, fontWeight: '800', marginTop: 2 }}>
                    {star}★
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={styles.ratingScorePill}>
              <Text style={styles.ratingScorePillText}>
                {ratingStars === 5 ? '🌟 5 Stars — Excellent Ride' :
                 ratingStars === 4 ? '👍 4 Stars — Very Good' :
                 ratingStars === 3 ? '👌 3 Stars — Average' :
                 ratingStars === 2 ? '😐 2 Stars — Fair' :
                 ratingStars === 1 ? '⚠️ 1 Star — Below Expectations' :
                 'Tap any star above to rate'}
              </Text>
            </View>

            <Btn
              label={submittingRating ? 'Submitting…' : `Submit ⭐ ${ratingStars}-Star Rating`}
              onPress={() => handleSubmitRating(ratingStars)}
              loading={submittingRating}
              disabled={ratingStars < 1 || submittingRating}
              style={{ marginTop: 14 }}
            />

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
              <TouchableOpacity
                onPress={handleLaterRating}
                style={{
                  flex: 1,
                  paddingVertical: 11,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: '#223A54',
                  alignItems: 'center',
                }}
              >
                <Text style={{ color: '#27C7B5', fontSize: 13.5, fontWeight: '700' }}>Later</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleSkipRating}
                style={{
                  flex: 1,
                  paddingVertical: 11,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: '#223A54',
                  alignItems: 'center',
                }}
              >
                <Text style={{ color: colors.text3, fontSize: 13.5, fontWeight: '700' }}>Skip</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ── SOS Emergency Modal: Open with (Call & SMS Only) ── */}
      <Modal
        visible={showSosModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowSosModal(false)}
      >
        <TouchableOpacity
          style={styles.sosBackdrop}
          activeOpacity={1}
          onPress={() => setShowSosModal(false)}
        >
          <TouchableOpacity
            activeOpacity={1}
            style={[
              styles.openWithSheet,
              { backgroundColor: isDark ? '#161b22' : '#ffffff', borderColor: isDark ? '#30363d' : '#e2e8f0' }
            ]}
          >
            <View style={styles.sheetHandle} />

            <View style={styles.openWithHeader}>
              <Text style={[styles.openWithTitle, { color: isDark ? '#F8FAFC' : '#102A43' }]}>Open with</Text>
              <TouchableOpacity
                onPress={() => setShowSosModal(false)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Text style={{ color: isDark ? colors.text3 : '#64748b', fontSize: 16, fontWeight: '700' }}>✕</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.openWithRow}>
              <TouchableOpacity
                style={styles.openWithItem}
                onPress={() => {
                  setShowSosModal(false);
                  handleDialSosCall();
                }}
                activeOpacity={0.7}
              >
                <View style={[styles.openWithIconCircle, { backgroundColor: '#16865D' }]}>
                  <Text style={{ fontSize: 28 }}>📞</Text>
                </View>
                <Text style={[styles.openWithItemLabel, { color: isDark ? '#F8FAFC' : '#102A43' }]}>Call</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.openWithItem}
                onPress={() => {
                  setShowSosModal(false);
                  handleSendSosSms();
                }}
                activeOpacity={0.7}
              >
                <View style={[styles.openWithIconCircle, { backgroundColor: '#2563eb' }]}>
                  <Text style={{ fontSize: 28 }}>💬</Text>
                </View>
                <Text style={[styles.openWithItemLabel, { color: isDark ? '#F8FAFC' : '#102A43' }]}>SMS</Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* Seeker Cancellation Reason Modal */}
      <CancelReasonModal
        visible={showCancelModal}
        title="Cancel Booking"
        loading={actionLoading}
        onClose={() => setShowCancelModal(false)}
        onConfirm={confirmCancelBookingWithReason}
      />

      {/* Floating HOGO AI Assistant Button */}
      <FloatingChatBot />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  centerContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  emptyContainer: { flex: 1, justifyContent: 'center' },
  loadingText: { color: colors.text2, marginTop: 14, fontSize: 14, fontWeight: '600' },
  scroll: { padding: spacing.md, paddingBottom: 110 },

  /* Rating Modal Styles */
  ratingBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.82)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.lg,
  },
  ratingCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: spacing.lg,
    width: '100%',
    maxWidth: 360,
    borderWidth: 1.5,
    borderColor: colors.accent,
  },
  ratingTitle: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 6,
  },
  ratingSub: {
    color: colors.text2,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
    marginBottom: 16,
  },
  ratingStarRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 4,
    marginBottom: 12,
  },
  ratingScorePill: {
    alignSelf: 'center',
    backgroundColor: 'rgba(0, 168, 150, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(0, 168, 150, 0.4)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: radius.full,
    marginBottom: 14,
  },
  ratingScorePillText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  privacyNoticeBox: {
    backgroundColor: '#0c1017',
    borderRadius: radius.md,
    padding: 10,
    borderWidth: 1,
    borderColor: '#30363d',
  },
  privacyNoticeText: {
    color: colors.text3,
    fontSize: 11,
    lineHeight: 16,
  },

  preDepartureNoticeBox: {
    backgroundColor: '#121722',
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: radius.lg,
    padding: 14,
    marginBottom: spacing.md,
  },
  preDepartureTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 4,
  },
  preDepartureSub: {
    color: colors.text2,
    fontSize: 12.5,
    lineHeight: 17,
    textAlign: 'center',
  },

  radarCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  radarHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  livePulseDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.green,
    marginRight: 8,
  },
  radarTitle: {
    color: colors.green,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    flex: 1,
  },
  timerBadge: {
    backgroundColor: colors.surface2,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
  },
  timerText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
  },
  expandMapBtn: {
    backgroundColor: colors.accentDim,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  expandMapBtnText: {
    color: colors.accent,
    fontSize: 10.5,
    fontWeight: '800',
  },

  routeDiagram: {
    paddingVertical: 8,
  },
  routeNode: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  nodeIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nodeLabel: {
    color: colors.text3,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  nodeAddress: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  nodeConnector: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: 8,
    paddingLeft: 17,
  },
  connectorLine: {
    width: 2,
    height: 32,
    backgroundColor: colors.border,
  },
  liveCarBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.accentDim,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
    marginLeft: 14,
    gap: 6,
    borderWidth: 1,
    borderColor: colors.accent + '55',
  },
  liveCarText: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
  },

  telemetryBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: colors.surface2,
    borderRadius: radius.lg,
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginTop: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  telemetryItem: {
    alignItems: 'center',
    flex: 1,
  },
  telemetryLabel: {
    color: colors.text3,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginBottom: 3,
  },
  telemetryVal: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '800',
  },
  telemetryDivider: {
    width: 1,
    height: 24,
    alignSelf: 'center',
    backgroundColor: colors.border,
  },

  coordCard: {
    backgroundColor: colors.surface2,
    borderRadius: radius.lg,
    padding: 12,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
  },
  coordTitle: {
    color: colors.text2,
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 4,
  },
  coordText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '700',
  },

  sosSentBanner: {
    backgroundColor: 'rgba(224,85,85,0.15)',
    borderRadius: radius.md,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: colors.red + '55',
  },
  sosSentText: {
    color: colors.red,
    fontSize: 13,
    fontWeight: '800',
    textAlign: 'center',
  },

  actionRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 4,
  },
  sosBtn: {
    flex: 1,
    backgroundColor: colors.red,
    borderRadius: radius.lg,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sosBtnText: {
    color: '#fff',
    fontSize: 12.5,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  sosActionButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: radius.md,
  },
  sosActionTitle: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '800',
  },
  sosActionSub: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 10,
    fontWeight: '600',
  },
  sosBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'flex-end',
  },
  openWithSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 34,
  },
  sheetHandle: {
    width: 40,
    height: 4,
    backgroundColor: '#64748b',
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 16,
    opacity: 0.5,
  },
  openWithHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
    paddingHorizontal: 4,
  },
  openWithTitle: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  openWithRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  openWithItem: {
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  openWithIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 3.84,
  },
  openWithItemLabel: {
    fontSize: 14,
    fontWeight: '700',
  },
  detailsBtn: {
    flex: 1,
    backgroundColor: colors.surface2,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailsBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  driverCard: {
    backgroundColor: 'rgba(0, 168, 150,0.07)',
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: 'rgba(0, 168, 150,0.25)',
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  driverSectionTitle: {
    color: colors.accent,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 10,
  },
  driverRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 12,
  },
  driverAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.accentDim,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: colors.accent,
  },
  driverAvatarText: { color: colors.accent, fontSize: 16, fontWeight: '800' },
  driverName: { color: colors.text, fontSize: 15, fontWeight: '800' },
  driverVehicleName: { color: colors.accent, fontSize: 12, fontWeight: '700', marginTop: 2 },
  plateContainer: {
    backgroundColor: '#000',
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  plateText: { color: colors.accent, fontSize: 12, fontWeight: '900', letterSpacing: 1 },
  driverDetailsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.08)',
    paddingTop: 10,
  },
  driverGridItem: {
    minWidth: 100,
  },
  driverGridLabel: {
    color: colors.text3,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  driverGridVal: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  driverControlCard: {
    backgroundColor: '#0c1017',
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: radius.xl,
    padding: 16,
    marginBottom: 14,
  },
  driverControlTitle: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.8,
    marginBottom: 12,
  },
  completeRideBtn: {
    backgroundColor: colors.green,
    borderRadius: radius.lg,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  completeRideBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '900',
  },
  driverSubBtn: {
    flex: 1,
    backgroundColor: '#131822',
    borderWidth: 1,
    borderColor: '#1e2636',
    borderRadius: radius.md,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  driverSubBtnText: {
    color: colors.text2,
    fontSize: 12,
    fontWeight: '700',
  },
  passengerCancelBtn: {
    backgroundColor: '#141824',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.35)',
    borderRadius: radius.lg,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  passengerCancelText: {
    color: colors.red,
    fontSize: 13,
    fontWeight: '700',
  },
  seekerFareCard: {
    backgroundColor: 'rgba(0, 168, 150, 0.12)',
    borderWidth: 1.5,
    borderColor: '#007F73',
    borderRadius: radius.md,
    padding: 12,
  },
  seekerFareTag: {
    color: '#007F73',
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  seekerFareSub: {
    color: colors.text2,
    fontSize: 11,
    marginTop: 2,
  },
  seekerFareAmount: {
    color: '#007F73',
    fontSize: 20,
    fontWeight: '900',
  },
  seekerFarePerSeat: {
    color: colors.text3,
    fontSize: 10,
    fontWeight: '700',
  },
  call112Btn: {
    backgroundColor: 'rgba(255, 68, 68, 0.18)',
    borderWidth: 1.5,
    borderColor: colors.red,
    borderRadius: radius.lg,
    paddingHorizontal: 16,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  call112BtnText: {
    color: colors.red,
    fontSize: 13,
    fontWeight: '900',
  },
  terminalStatusCard: {
    borderRadius: radius.xl,
    borderWidth: 1.5,
    padding: 24,
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  terminalStatusTitle: {
    fontSize: 20,
    fontWeight: '800',
    marginBottom: 6,
    textAlign: 'center',
  },
  terminalStatusSub: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
    maxWidth: 300,
    marginBottom: 16,
  },
  terminalRouteBox: {
    width: '100%',
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: 14,
  },
});