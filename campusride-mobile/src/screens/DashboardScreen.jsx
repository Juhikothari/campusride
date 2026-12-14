import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  ActivityIndicator, Alert as RNAlert, Linking, Modal,
  Animated, Easing, Dimensions, Platform, RefreshControl,
  DeviceEventEmitter, AppState,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import TopHeader from '../components/TopHeader';
import { RatingModal, PRERIDE_CHECKLIST_ITEMS } from './ExtraScreens';
import LiveMapView from '../components/LiveMapView';
import FloatingChatBot from '../components/FloatingChatBot';
import CancelReasonModal from '../components/CancelReasonModal';
import { subscribeToCommunityUnread, getCommunityUnreadCount, subscribeToNotifications, syncCollegeChatUnread, resolveCollegeChatLastSeen, getSharedSocket } from '../hooks/useSocket';
import { Btn } from '../components/UI';
import { colors, spacing, radius } from '../theme';
import * as api from '../services/api';
import { getDisplayUSN } from '../utils/usn';
import { formatDateDMY } from '../utils/date';
import { openGoogleMaps } from '../utils/maps';
import { calculateRideFare, haversineDistanceKm } from '../utils/pricing';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

const MAIN_SERVICES = [
  {
    key: 'SearchRides',
    title: 'Find a Ride',
    sub: 'Match with commuters on your route',
    iconBg: '#1a2233',
  },
  {
    key: 'CreateRide',
    title: 'Need a Ride',
    sub: 'Offer a ride and travel together',
    iconBg: '#1c2630',
  },
  {
    key: 'Community',
    title: 'Community',
    sub: 'Posts, chat and campus alerts',
    iconBg: '#223A54',
  },
  {
    key: 'WalkTogether',
    title: 'Nadi',
    sub: 'Find someone walking the same campus route',
    iconBg: '#222328',
  },
];

export default function DashboardScreen({ navigation }) {
  const { user, profileHydrated } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const [activeTrip, setActiveTrip] = useState(null);
  const [showRatingModal, setShowRatingModal] = useState(false);
  const [ratingQueue, setRatingQueue] = useState([]);
  const [hasRated, setHasRated] = useState(false);
  const [inlineChecks, setInlineChecks] = useState(() => Object.fromEntries(PRERIDE_CHECKLIST_ITEMS.map(c => [c.key, false])));
  const [inlineSubmitting, setInlineSubmitting] = useState(false);
  const [driverStopIdx, setDriverStopIdx] = useState(1);
  const [pendingStartAfterPickup, setPendingStartAfterPickup] = useState(false);
  const [showSeekerCancelModal, setShowSeekerCancelModal] = useState(false);
  const [cancellingTrip, setCancellingTrip] = useState(false);
  const [tripRole,   setTripRole]   = useState('driver'); // 'driver' | 'rider'
  const [pickupEta,  setPickupEta]  = useState(null); // { etaMins, distKm, isLiveGps }
  const [loading,    setLoading]    = useState(false);

  // Per-user Testing popup & Onboarding Tour states
  const [showBetaDisclaimer, setShowBetaDisclaimer] = useState(false);
  const [showOnboardingPopup, setShowOnboardingPopup] = useState(false);
  const [popupStep, setPopupStep] = useState(0); // 0 to 3 for the 4 options
  const [isTourActive, setIsTourActive] = useState(false);
  const [tourStep, setTourStep] = useState(1); // 1 to 4
  const [unreadCommunityCount, setUnreadCommunityCount] = useState(getCommunityUnreadCount());

  // Refs for auto-scrolling to options on dashboard & tracking in-session skipped rating prompts
  // (Never persisted across app restarts: if unsubmitted, closing & reopening app always re-prompts)
  const scrollViewRef = useRef(null);
  const serviceCardPositions = useRef({});
  const dismissedRatingKeysRef = useRef(new Set());
  const promptedRatingRideRef = useRef(null);
  const lastActiveTripIdRef = useRef(null);
  const isRatingModalOpenRef = useRef(false);
  const hasCheckedInitialRatingsRef = useRef(false);
  const lastPendingCheckAtRef = useRef(0);

  useEffect(() => {
    isRatingModalOpenRef.current = showRatingModal;
  }, [showRatingModal]);

  useEffect(() => {
    const unsub = subscribeToCommunityUnread((cnt) => {
      setUnreadCommunityCount(cnt);
    });
    return unsub;
  }, []);

  const userKey = user?._id || user?.id || user?.email || (user?.phone ? String(user.phone) : 'guest');
  const firstName = user?.name ? user.name.split(' ')[0] : 'Commuter';
  const collegeName = user?.college || (profileHydrated ? 'Campus Verified' : 'Loading campus...');

  // Animation values for vehicle and pointing indicator
  const bikeAnim = useRef(new Animated.Value(0)).current;
  const pointerAnim = useRef(new Animated.Value(0)).current;
  const progressAnim = useRef(new Animated.Value(0)).current;
  const bikeBounceAnim = useRef(new Animated.Value(0)).current;
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const stepContentAnim = useRef(new Animated.Value(1)).current;

  // Icon pulse animation loop
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.07,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulseAnim]);

  // Subtle bike riding bounce loop
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(bikeBounceAnim, {
          toValue: -3,
          duration: 250,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
        Animated.timing(bikeBounceAnim, {
          toValue: 0,
          duration: 250,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [bikeBounceAnim]);

  // Continuous vehicle cruising animation
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(bikeAnim, {
          toValue: 1,
          duration: 2000,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(bikeAnim, {
          toValue: 0,
          duration: 0,
          useNativeDriver: true,
        }),
      ])
    ).start();
  }, [bikeAnim]);

  // Pointing beacon bounce animation
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pointerAnim, {
          toValue: 8,
          duration: 500,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pointerAnim, {
          toValue: 0,
          duration: 500,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ])
    ).start();
  }, [pointerAnim]);

  // Per-user First-time Beta Disclaimer & Onboarding Tour checks
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const betaKey = `@has_seen_beta_testing_popup_${userKey}`;
        const seenBeta = await AsyncStorage.getItem(betaKey);
        if (!seenBeta && mounted) {
          setShowBetaDisclaimer(true);
        }

        const onbKey = `@has_seen_onboarding_tour_${userKey}`;
        const showOnb = await AsyncStorage.getItem('@show_onboarding_carousel');
        const seenOnb = await AsyncStorage.getItem(onbKey);
        if ((showOnb === 'true' || !seenOnb) && mounted) {
          setShowOnboardingPopup(true);
        }
      } catch {}
    })();
    return () => { mounted = false; };
  }, [userKey]);

  const dismissBetaDisclaimer = async () => {
    setShowBetaDisclaimer(false);
    try {
      await AsyncStorage.setItem(`@has_seen_beta_testing_popup_${userKey}`, 'true');
    } catch {}
  };

  const handleSkipOnboarding = async () => {
    setShowOnboardingPopup(false);
    setIsTourActive(false);
    try {
      await AsyncStorage.setItem(`@has_seen_onboarding_tour_${userKey}`, 'true');
      await AsyncStorage.setItem('@show_onboarding_carousel', 'false');
    } catch {}
  };

  const finishTour = async () => {
    setIsTourActive(false);
    setShowOnboardingPopup(false);
    try {
      await AsyncStorage.setItem(`@has_seen_onboarding_tour_${userKey}`, 'true');
      await AsyncStorage.setItem('@show_onboarding_carousel', 'false');
    } catch {}
  };

  const peekTimeoutRef = useRef(null);

  const ONBOARDING_STEPS = [
    {
      step: 1,
      icon: '🤝',
      tagline: 'CAMPUS COMMUTE REIMAGINED',
      title: 'Meet HOGO',
      desc: 'Find matching buddy, travel together across campus, walk safer in groups, and stay connected!',
      btnLabel: 'Next →',
      targetKey: null,
      screenName: null,
    },
    {
      step: 2,
      icon: '🔍',
      tagline: 'NEVER COMMUTE ALONE',
      title: 'Find a Ride',
      desc: 'Need a ride? Connect with verified peers heading along your exact route in seconds. Commute together effortlessly.',
      btnLabel: 'Next →',
      targetKey: 'SearchRides',
      screenName: 'SearchRides',
    },
    {
      step: 3,
      icon: '🏍️',
      tagline: 'EMPTY SEATS? SHARE THE RIDE',
      title: 'Need a Ride',
      desc: 'Riding or driving to campus? Post your route, pick up verified classmates, and travel to college together with ease.',
      btnLabel: 'Next →',
      targetKey: 'CreateRide',
      screenName: 'CreateRide',
    },
    {
      step: 4,
      icon: '💬',
      tagline: 'YOUR CAMPUS PULSE',
      title: 'College Community',
      desc: 'Verified student lounge for route updates, transit alerts, question boards, and real-time campus chat.',
      btnLabel: 'Next →',
      targetKey: 'Community',
      screenName: 'Community',
    },
    {
      step: 5,
      icon: '🚶‍♀️',
      tagline: 'SAFETY IN NUMBERS',
      title: 'Nadi (Walk Together)',
      desc: 'Heading across campus or to the metro? Pair up with verified walking companions anytime. Auto-disappears after 24 hrs.',
      btnLabel: 'Next →',
      targetKey: 'WalkTogether',
      screenName: 'WalkTogether',
    },
    {
      step: 6,
      icon: '🛡️',
      tagline: 'VERIFIED & IN CONTROL',
      title: 'Profile & Security',
      desc: 'View your uploaded KYC documents, register vehicles, check ride history, and toggle dark/light theme anytime.',
      btnLabel: 'Next →',
      targetKey: 'Profile',
      screenName: 'Profile',
    },
    {
      step: 7,
      icon: '🎉',
      tagline: "YOU'RE READY TO ROLL!",
      title: 'All Set for HOGO',
      desc: 'Connect with peers, travel safe, and make campus commutes fast and fun. Enjoy riding together!',
      btnLabel: "Let's Ride 🚀",
      targetKey: null,
      screenName: null,
    },
  ];

  const handleNextOnboarding = () => {
    if (popupStep === ONBOARDING_STEPS.length - 1) {
      finishTour();
      return;
    }
    const nextIdx = popupStep + 1;
    goToStep(nextIdx);
  };

  // Helper for navigating onboarding steps
  const goToStep = (stepIdx) => {
    try {
      const clamped = Math.max(0, Math.min(ONBOARDING_STEPS.length - 1, stepIdx));
      setPopupStep(clamped);

      // Animate progress fill with clamp
      Animated.timing(progressAnim, {
        toValue: clamped / (ONBOARDING_STEPS.length - 1),
        duration: 350,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }).start();

      // Trigger step content transition safely with JS driver
      stepContentAnim.setValue(0);
      Animated.timing(stepContentAnim, {
        toValue: 1,
        duration: 250,
        useNativeDriver: false,
      }).start();

      // Scroll dashboard to match active feature
      const target = ONBOARDING_STEPS[clamped];
      if (target?.targetKey) {
        if (target.targetKey === 'Profile') {
          scrollViewRef.current?.scrollTo({ y: 0, animated: true });
        } else if (serviceCardPositions.current?.[target.targetKey] != null) {
          const yPos = serviceCardPositions.current[target.targetKey];
          setTimeout(() => {
            try {
              scrollViewRef.current?.scrollTo({
                y: Math.max(0, yPos - 120),
                animated: true,
              });
            } catch (e) {}
          }, 100);
        }
      }
    } catch (err) {
      console.log('goToStep error:', err);
    }
  };

  const navigateToOption = (stepIndex) => {
    goToStep(stepIndex - 1);
  };
  const TOUR_STEPS = ONBOARDING_STEPS;
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setPendingStartAfterPickup(false);
    if (activeTrip?._id || activeTrip?.id) {
      const rId = activeTrip._id || activeTrip.id;
      AsyncStorage.getItem(`@ride_stop_idx_${rId}`).then(val => {
        if (val) setDriverStopIdx(parseInt(val, 10) || 1);
      }).catch(() => {});
    }
  }, [activeTrip?._id, activeTrip?.id]);

  const advanceDriverStop = (nextIdx) => {
    setDriverStopIdx(nextIdx);
    const rId = activeTrip?._id || activeTrip?.id;
    if (rId) {
      AsyncStorage.setItem(`@ride_stop_idx_${rId}`, String(nextIdx)).catch(() => {});
      DeviceEventEmitter.emit('RIDE_STOP_UPDATED', { rideId: rId, stopIdx: nextIdx });
    }
  };

  const tripStops = useMemo(() => {
    if (!activeTrip) return [];
    const list = [];
    list.push({ type: 'start', label: 'Start', address: activeTrip.pickup?.address || 'Start' });
    const passengers = activeTrip.passengersList || [];
    passengers.forEach((p, i) => {
      list.push({ type: 'pickup', label: `Pickup ${p.usn || i + 1}`, usn: p.usn || `Seeker ${i + 1}`, address: p.pickupAddress || 'Pickup' });
    });
    passengers.forEach((p, i) => {
      list.push({ type: 'drop', label: `Drop ${p.usn || i + 1}`, usn: p.usn || `Seeker ${i + 1}`, address: p.dropAddress || 'Drop' });
    });
    list.push({ type: 'destination', label: 'Destination', address: activeTrip.drop?.address || 'Destination' });
    return list;
  }, [activeTrip]);

  const shouldSuppressRatingLocally = useCallback(async (rideId, targetId) => {
    if (!rideId) return true;
    const key = `${rideId}:${targetId || '*'}`;
    if (dismissedRatingKeysRef.current.has(key) || api.isRatingDismissedInSession(rideId, targetId)) {
      return true;
    }
    try {
      const raw = await AsyncStorage.getItem(`@rating_prompt_${rideId}_${targetId || 'all'}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.action === 'skip' || (parsed?.count || 0) >= 2) return true;
        if (parsed?.action === 'later' && parsed?.snoozedUntil && parsed.snoozedUntil > Date.now()) {
          return true;
        }
      }
      const [targetDone, rideDone, rideRated] = await Promise.all([
        targetId ? AsyncStorage.getItem(`@rated_target_${rideId}_${targetId}`).catch(() => null) : null,
        AsyncStorage.getItem(`@has_rated_ride_${rideId}`).catch(() => null),
        AsyncStorage.getItem(`@has_rated_${rideId}`).catch(() => null),
      ]);
      if (targetDone === 'true' || rideDone === 'true' || rideRated === 'true') return true;
    } catch {}
    return false;
  }, []);

  const fetchPendingRatingsFromServer = useCallback(async () => {
    if (isRatingModalOpenRef.current) return false;
    try {
      const res = await api.getPendingRatings();
      const serverList = Array.isArray(res?.pendingRatings) ? res.pendingRatings : [];
      const unseenThisLaunch = [];
      for (const item of serverList) {
        if (promptedRatingRideRef.current && String(promptedRatingRideRef.current) === String(item.rideId)) {
          continue;
        }
        const suppressed = await shouldSuppressRatingLocally(item.rideId, item.targetId);
        if (!suppressed) unseenThisLaunch.push(item);
      }
      if (unseenThisLaunch.length > 0) {
        promptedRatingRideRef.current = String(unseenThisLaunch[0].rideId);
        setRatingQueue(unseenThisLaunch);
        setShowRatingModal(true);
        return true;
      }
    } catch {}
    return false;
  }, [shouldSuppressRatingLocally]);

  const enqueueRatingTargets = useCallback(async ({ rideId, role, passengers = [], provider = null }) => {
    if (!rideId) return;
    const candidates = [];
    if (role === 'driver') {
      const accepted = (Array.isArray(passengers) ? passengers : []).filter(p => !p.status || p.status === 'accepted');
      accepted.forEach((p, idx) => {
        const sObj = p?.seeker || p?.seekerId || p;
        const targetId = sObj?._id || sObj?.id || (typeof sObj === 'string' ? sObj : null);
        if (!targetId) return;
        const usnLabel = p?.usn && p.usn !== 'Buddy'
          ? p.usn
          : getDisplayUSN(sObj, `Buddy ${idx + 1}`);
        candidates.push({
          rideId,
          targetUser: sObj,
          targetId: String(targetId),
          targetRole: 'buddy',
          buddyLabel: accepted.length > 1 ? `Seeker ${idx + 1} (${usnLabel})` : usnLabel,
        });
      });
    } else if (provider) {
      const targetId = provider?._id || provider?.id || (typeof provider === 'string' ? provider : null);
      if (targetId) {
        candidates.push({
          rideId,
          targetUser: provider,
          targetId: String(targetId),
          targetRole: 'driver',
          buddyLabel: getDisplayUSN(provider, 'your Rider'),
        });
      }
    }

    const pending = [];
    for (const c of candidates) {
      if (!(await shouldSuppressRatingLocally(rideId, c.targetId))) {
        pending.push(c);
      }
    }
    if (pending.length > 0) {
      promptedRatingRideRef.current = String(rideId);
      setRatingQueue(pending);
      setShowRatingModal(true);
    }
  }, [shouldSuppressRatingLocally]);

  // Show RatingModal ONCE right when the active ride finishes (never loops on dismissal or historical rides)
  useEffect(() => {
    const rId = activeTrip?._id || activeTrip?.id;
    if (!rId) return;
    const rIdStr = String(rId);

    if (activeTrip?.status === 'active' || activeTrip?.status === 'in-progress') {
      if (lastActiveTripIdRef.current !== rIdStr) {
        lastActiveTripIdRef.current = rIdStr;
        setHasRated(false);
      }
      return;
    }

    if (activeTrip?.status === 'completed' && !hasRated && !showRatingModal && promptedRatingRideRef.current !== rIdStr) {
      promptedRatingRideRef.current = rIdStr;
      Promise.all([
        AsyncStorage.getItem(`@has_rated_${rIdStr}`),
        AsyncStorage.getItem(`@has_rated_ride_${rIdStr}`),
      ]).then(([v1, v2]) => {
        if (v1 === 'true' || v2 === 'true') {
          setHasRated(true);
          setActiveTrip(null);
        } else {
          enqueueRatingTargets({
            rideId: rIdStr,
            role: tripRole,
            passengers: activeTrip.passengersList || activeTrip.passengers || [],
            provider: activeTrip.providerId || activeTrip.provider,
          }).catch(() => {});
        }
      }).catch(() => {});
    }
  }, [activeTrip?.status, hasRated, showRatingModal, activeTrip?._id, activeTrip?.id, tripRole, enqueueRatingTargets]);

  // Load active trip status
  const fetchActiveTrip = useCallback(async () => {
    try {
      const [bookingsRes, ridesRes, requestsRes] = await Promise.allSettled([
        api.getMyBookings(),
        api.getMyRides(),
        api.getRideRequests(),
      ]);

      const rides = ridesRes.status === 'fulfilled' ? (Array.isArray(ridesRes.value) ? ridesRes.value : ridesRes.value?.rides || []) : [];
      const bookings = bookingsRes.status === 'fulfilled' ? (Array.isArray(bookingsRes.value) ? bookingsRes.value : bookingsRes.value?.bookings || []) : [];
      const requests = requestsRes.status === 'fulfilled' ? (Array.isArray(requestsRes.value) ? requestsRes.value : requestsRes.value?.requests || []) : [];

      // Check if user is provider of an in-progress ride, OR an active ride that has at least one accepted passenger!
      const activeDriverRide = rides.find(r => {
        if (r.status === 'completed' || r.status === 'cancelled') return false;
        if (r.status === 'in-progress') return true;
        if (r.status === 'active') {
          return requests.some(b => (b.rideId === r._id || b.rideId?._id === r._id) && b.status === 'accepted');
        }
        return false;
      });

      if (activeDriverRide) {
        const matchedBookings = requests.filter(b => (b.rideId === activeDriverRide._id || b.rideId?._id === activeDriverRide._id) && b.status === 'accepted');
        const passengerNames = matchedBookings.map(b => getDisplayUSN(b.seekerId, 'Buddy')).filter(Boolean);
        const passengerColleges = matchedBookings.map(b => b.seekerId?.college).filter(Boolean);
        const passengerPhones = matchedBookings.map(b => b.seekerId?.phone).filter(Boolean);
        const isChecklistDone = activeDriverRide.seekerChecklistCompleted || matchedBookings.some(b => b.checklistCompleted);

        const passengersList = matchedBookings.map(b => ({
          name: 'Buddy',
          usn: getDisplayUSN(b.seekerId, 'Buddy'),
          college: b.seekerId?.college || activeDriverRide.college || 'Campus Commuter',
          phone: b.seekerId?.phone || null,
          seats: b.seats || 1,
          bookingId: b._id,
          seeker: b.seekerId,
          stopStatus: b.stopStatus || 'waiting',
          riderArrived: Boolean(b.riderArrived),
          checklistCompleted: Boolean(b.checklistCompleted),
          pickupAddress: b.pickup?.address || activeDriverRide.pickup?.address || 'Pickup',
          dropAddress: b.drop?.address || activeDriverRide.drop?.address || 'Drop',
        }));

        let passengerPhone = passengerPhones[0] || null;
        if (!passengerPhone && activeDriverRide.passengers?.length > 0) {
          passengerPhone = activeDriverRide.passengers[0]?.seeker?.phone || null;
        }

        setActiveTrip({
          ...activeDriverRide,
          passengersList,
          matchedPassengerName: passengerNames[0] || (passengerNames.length > 0 ? passengerNames.join(', ') : 'Buddy'),
          matchedPassengerCollege: passengerColleges[0] || activeDriverRide.college || 'Campus Commuter',
          matchedPassengerPhone: passengerPhone,
          hasAcceptedBookings: matchedBookings.length > 0,
          seekerChecklistCompleted: isChecklistDone,
        });
        setTripRole('driver');
        return;
      }

      // Check if user is passenger with an accepted booking
      const activeSeekerBooking = bookings.find(b =>
        b.status === 'accepted' &&
        b.rideId?.status !== 'completed' &&
        b.rideId?.status !== 'cancelled' &&
        (b.rideId?.status === 'in-progress' || b.rideId?.status === 'active')
      );
      if (activeSeekerBooking?.rideId) {
        let seekerFare = activeSeekerBooking.fare;
        if (!seekerFare && activeSeekerBooking.pickup && activeSeekerBooking.drop) {
          const pLat = activeSeekerBooking.pickup.coordinates?.[1] || activeSeekerBooking.pickup.lat;
          const pLng = activeSeekerBooking.pickup.coordinates?.[0] || activeSeekerBooking.pickup.lng;
          const dLat = activeSeekerBooking.drop.coordinates?.[1] || activeSeekerBooking.drop.lat;
          const dLng = activeSeekerBooking.drop.coordinates?.[0] || activeSeekerBooking.drop.lng;
          if (pLat && dLat) {
            const dist = haversineDistanceKm(pLat, pLng, dLat, dLng);
            seekerFare = calculateRideFare(dist, activeSeekerBooking.rideId?.vehicleType || 'car');
          }
        }
        if (!seekerFare) {
          const ridePickup = activeSeekerBooking.rideId?.pickup;
          const rideDrop = activeSeekerBooking.rideId?.drop;
          const rLat1 = ridePickup?.coordinates?.[1] || ridePickup?.lat;
          const rLng1 = ridePickup?.coordinates?.[0] || ridePickup?.lng;
          const rLat2 = rideDrop?.coordinates?.[1] || rideDrop?.lat;
          const rLng2 = rideDrop?.coordinates?.[0] || rideDrop?.lng;
          if (rLat1 && rLat2) {
            const dist = haversineDistanceKm(rLat1, rLng1, rLat2, rLng2);
            seekerFare = calculateRideFare(dist, activeSeekerBooking.rideId?.vehicleType || 'car');
          }
        }

        const rId = activeSeekerBooking.rideId._id || activeSeekerBooking.rideId.id;
        const uid = user?._id || user?.userId || user?.id || 'user';
        const [localDone, localItemsRaw] = await Promise.all([
          AsyncStorage.getItem(`@checklist_done_${rId}_${uid}`).catch(() => null),
          AsyncStorage.getItem(`@checklist_items_${rId}_${uid}`).catch(() => null),
        ]);
        const checklistDone = Boolean(activeSeekerBooking.checklistCompleted || localDone === 'true');
        if (checklistDone) {
          setInlineChecks(Object.fromEntries(PRERIDE_CHECKLIST_ITEMS.map(c => [c.key, true])));
        } else if (localItemsRaw) {
          try {
            const parsedItems = JSON.parse(localItemsRaw);
            if (parsedItems && typeof parsedItems === 'object') {
              setInlineChecks(prev => ({ ...prev, ...parsedItems }));
            }
          } catch {}
        }

        setActiveTrip({
          ...activeSeekerBooking.rideId,
          fare: seekerFare || activeSeekerBooking.fare || 35,
          seekerFare: seekerFare || activeSeekerBooking.fare || 35,
          bookedSeats: activeSeekerBooking.seats || 1,
          seatsAvailable: activeSeekerBooking.rideId?.seatsAvailable,
          riderReachedSeeker: Boolean(activeSeekerBooking.riderArrived ?? activeSeekerBooking.rideId?.riderReachedSeeker),
          seekerChecklistCompleted: checklistDone,
          myStopStatus: activeSeekerBooking.stopStatus || 'waiting',
          myBookingId: activeSeekerBooking._id || activeSeekerBooking.id,
          pickupLocation: activeSeekerBooking.pickup || activeSeekerBooking.rideId?.pickup,
          dropLocation: activeSeekerBooking.drop || activeSeekerBooking.rideId?.drop,
        });
        setActiveBookingId(activeSeekerBooking._id || activeSeekerBooking.id);
        setTripRole('rider');
        return;
      }

      setActiveTrip(null);
      setActiveBookingId(null);
      setPickupEta(null);
    } catch (err) {
      console.log('Error loading active trip:', err);
    }
  }, []);

  useEffect(() => {
    fetchActiveTrip();
    // Sync unread college chat messages on mount so count badge shows only new messages
    const uid = String(user?._id || user?.userId || user?.id || '');
    if (user?.college && uid) {
      resolveCollegeChatLastSeen(user)
        .then(async (lastSeen) => {
          const msgs = await api.getChatMessages(user.college).catch(() => []);
          if (!Array.isArray(msgs)) return;
          const unread = msgs.filter(m => {
            const sender = String(m.senderId?._id || m.senderId || '');
            const createdMs = m.createdAt ? new Date(m.createdAt).getTime() : 0;
            return sender && sender !== uid && createdMs > lastSeen;
          }).length;
          syncCollegeChatUnread(unread, true);
        })
        .catch(() => {});
    }
    const interval = setInterval(fetchActiveTrip, 15000);
    const unsubSocket = subscribeToNotifications((event, data) => {
      if (event === 'rider-arrived' || event === 'riderArrivedAtSeeker') {
        const curBId = activeBookingId ? String(activeBookingId) : null;
        const evtBId = data?.bookingId ? String(data.bookingId) : null;
        if (!curBId || !evtBId || curBId === evtBId) {
          setActiveTrip(prev => prev ? ({ ...prev, riderReachedSeeker: true }) : prev);
        }
      }
      if (event === 'rideCompleted') {
        setActiveTrip(prev => {
          if (prev && (!data?.rideId || String(data.rideId) === String(prev._id || prev.id))) {
            return { ...prev, status: 'completed' };
          }
          return prev;
        });
        return;
      }
      if (event === 'checklistCompleted') {
        setActiveTrip(prev => {
          if (!prev || (data?.rideId && String(prev._id || prev.id) !== String(data.rideId))) return prev;
          const myUid = user?._id || user?.userId || user?.id;
          const isDriverTrip = Boolean(myUid && String(prev.providerId?._id || prev.providerId) === String(myUid));
          const nextPax = Array.isArray(prev.passengersList)
            ? prev.passengersList.map(p => {
                const matchBooking = data?.bookingId && String(p.bookingId) === String(data.bookingId);
                const matchSeeker = data?.seekerId && String(p.seeker?._id || p.seeker?.id || p.seeker) === String(data.seekerId);
                return (matchBooking || matchSeeker) ? { ...p, checklistCompleted: true } : p;
              })
            : prev.passengersList;
          const allPaxDone = Array.isArray(nextPax) && nextPax.length > 0 && nextPax.every(p => Boolean(p.checklistCompleted));
          const isMyChecklistEvent = Boolean(
            (prev.myBookingId && data?.bookingId && String(prev.myBookingId) === String(data.bookingId)) ||
            (myUid && data?.seekerId && String(myUid) === String(data.seekerId))
          );
          return {
            ...prev,
            seekerChecklistCompleted: isDriverTrip
              ? Boolean(data?.seekerChecklistCompleted ?? allPaxDone ?? prev.seekerChecklistCompleted)
              : (isMyChecklistEvent ? true : prev.seekerChecklistCompleted),
            passengersList: nextPax,
          };
        });
        fetchActiveTrip();
        return;
      }
      if ([
        'booking-cancelled', 'rideCancelled', 'active-trip-changed',
        'rider-arrived', 'riderArrivedAtSeeker',
        'stop-updated', 'passengerPickedUp',
        'rideStarted', 'booking-response', 'new-booking'
      ].includes(event)) {
        fetchActiveTrip();
      }
    });
    const unsubFocus = navigation?.addListener ? navigation.addListener('focus', () => {
      fetchActiveTrip();
    }) : () => {};
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        fetchActiveTrip();
        // Check once on returning to foreground only if >= 12 hours elapsed (for next-day "Later" reminders)
        if (Date.now() - lastPendingCheckAtRef.current > 12 * 60 * 60 * 1000) {
          lastPendingCheckAtRef.current = Date.now();
          fetchPendingRatingsFromServer();
        }
      }
    });
    const subTripUpdated = DeviceEventEmitter.addListener('ACTIVE_TRIP_UPDATED', fetchActiveTrip);
    const subBookingChanged = DeviceEventEmitter.addListener('BOOKING_STATUS_CHANGED', fetchActiveTrip);
    const subChecklistSync = DeviceEventEmitter.addListener('CHECKLIST_COMPLETED', (payload) => {
      if (!payload?.rideId) return;
      setActiveTrip(prev => {
        if (!prev || String(prev._id || prev.id) !== String(payload.rideId)) return prev;
        if (payload.completed !== false) {
          setInlineChecks(Object.fromEntries(PRERIDE_CHECKLIST_ITEMS.map(c => [c.key, true])));
          return { ...prev, seekerChecklistCompleted: true };
        }
        return prev;
      });
      if (payload.completed === false && payload.checks) {
        setInlineChecks(prev => ({ ...prev, ...payload.checks }));
      }
    });

    if (!hasCheckedInitialRatingsRef.current) {
      hasCheckedInitialRatingsRef.current = true;
      lastPendingCheckAtRef.current = Date.now();
      fetchPendingRatingsFromServer();
    }

    return () => {
      clearInterval(interval);
      unsubSocket();
      unsubFocus();
      appStateSub?.remove?.();
      subTripUpdated.remove();
      subBookingChanged.remove();
      subChecklistSync.remove();
    };
  }, [fetchActiveTrip, fetchPendingRatingsFromServer, user?.college, user?._id, user?.userId, user?.id, navigation]);

  // Live pre-arrival pickup ETA & socket tracking updates for seeker waiting for rider
  useEffect(() => {
    const rideId = activeTrip?._id || activeTrip?.id;
    const isWaitingSeeker = Boolean(
      tripRole === 'rider' &&
      rideId &&
      !activeTrip?.riderReachedSeeker &&
      activeTrip?.myStopStatus !== 'picked_up' &&
      activeTrip?.myStopStatus !== 'dropped' &&
      activeTrip?.status !== 'completed' &&
      activeTrip?.status !== 'cancelled'
    );
    if (!isWaitingSeeker) {
      setPickupEta(null);
      return;
    }

    const extractPt = (loc) => {
      if (!loc) return null;
      if (loc.lat != null && loc.lng != null) {
        const lat = Number(loc.lat), lng = Number(loc.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
      }
      if (loc.latitude != null && loc.longitude != null) {
        const lat = Number(loc.latitude), lng = Number(loc.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
      }
      if (Array.isArray(loc.coordinates) && loc.coordinates.length >= 2) {
        const c0 = Number(loc.coordinates[0]), c1 = Number(loc.coordinates[1]);
        if (Number.isFinite(c0) && Number.isFinite(c1)) {
          return c0 > 50 ? { lat: c1, lng: c0 } : { lat: c0, lng: c1 };
        }
      }
      return null;
    };

    const driverPt = extractPt(activeTrip?.providerLocation) || extractPt(activeTrip?.pickup);
    const seekerPickupPt = extractPt(activeTrip?.pickupLocation) || extractPt(activeTrip?.pickup);
    const isLiveGps = activeTrip?.providerLocation?.source === 'tracking';

    let mounted = true;
    if (driverPt && seekerPickupPt) {
      const distKm = haversineDistanceKm(driverPt.lat, driverPt.lng, seekerPickupPt.lat, seekerPickupPt.lng);
      if (Number.isFinite(distKm)) {
        const estMins = distKm < 0.08 ? 1 : Math.max(1, Math.round((distKm / 22) * 60));
        setPickupEta({ etaMins: estMins, distKm, isLiveGps });
      }
      api.getOptimalRoute(driverPt.lat, driverPt.lng, seekerPickupPt.lat, seekerPickupPt.lng)
        .then((routeData) => {
          if (!mounted || !routeData) return;
          const rDist = Number(routeData.distanceKm);
          const rMins = Number(routeData.durationMin);
          if (Number.isFinite(rMins) && rMins > 0) {
            setPickupEta({
              etaMins: Math.max(1, Math.round(rMins)),
              distKm: Number.isFinite(rDist) ? rDist : distKm,
              isLiveGps,
            });
          }
        })
        .catch(() => {});
    }

    const socket = getSharedSocket(user?._id || user?.id || user?.userId, user?.role);
    const joinRoom = () => {
      try { socket?.emit('join-ride', String(rideId)); } catch {}
    };
    const onLoc = (payload) => {
      if (payload?.rideId && String(payload.rideId) !== String(rideId)) return;
      const lat = Number(payload?.latitude ?? payload?.lat);
      const lng = Number(payload?.longitude ?? payload?.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      setActiveTrip((prev) => prev ? ({
        ...prev,
        providerLocation: { lat, lng, time: Date.now(), source: 'tracking' },
      }) : prev);
    };

    if (socket) {
      if (socket.connected) joinRoom();
      socket.on('connect', joinRoom);
      socket.on('locationUpdate', onLoc);
    }

    return () => {
      mounted = false;
      if (socket) {
        socket.off('connect', joinRoom);
        socket.off('locationUpdate', onLoc);
      }
    };
  }, [
    tripRole,
    activeTrip?._id,
    activeTrip?.id,
    activeTrip?.riderReachedSeeker,
    activeTrip?.myStopStatus,
    activeTrip?.status,
    activeTrip?.providerLocation?.lat,
    activeTrip?.providerLocation?.lng,
    user?._id,
    user?.id,
    user?.userId,
    user?.role,
  ]);

  const handleManualRefresh = async () => {
    setRefreshing(true);
    await fetchActiveTrip();
    try {
      const cnt = getCommunityUnreadCount();
      setUnreadCommunityCount(cnt);
    } catch {}
    setRefreshing(false);
  };

  const [activeBookingId, setActiveBookingId] = useState(null);

  const handleCancelTrip = () => {
    if (!activeTrip) return;
    const isDriver = tripRole === 'driver';
    if (!isDriver && activeBookingId) {
      setShowSeekerCancelModal(true);
      return;
    }
    RNAlert.alert(
      isDriver ? '❌ Cancel Ride' : '❌ Cancel Booking',
      isDriver
        ? 'Are you sure you want to cancel this ride? All matched buddies will be notified.'
        : 'Are you sure you want to cancel your seat on this ride?',
      [
        { text: 'Keep Ride', style: 'cancel' },
        {
          text: 'Yes, Cancel',
          style: 'destructive',
          onPress: async () => {
            try {
              const rId = activeTrip._id || activeTrip.id;
              await api.cancelRide(rId, isDriver ? 'Cancelled by driver' : 'Cancelled by seeker');
              setActiveTrip(null);
              RNAlert.alert('Cancelled', isDriver ? 'Ride cancelled successfully.' : 'Booking cancelled successfully.');
            } catch (err) {
              RNAlert.alert('Error', err.message || 'Failed to cancel');
            }
          }
        }
      ]
    );
  };

  const confirmSeekerTripCancel = async (finalReason) => {
    if (!activeBookingId) return;
    setCancellingTrip(true);
    try {
      await api.cancelBooking(activeBookingId, finalReason);
      setShowSeekerCancelModal(false);
      setActiveTrip(null);
      setActiveBookingId(null);
      RNAlert.alert('Cancelled', 'Booking cancelled successfully.');
    } catch (err) {
      RNAlert.alert('Error', err.message || 'Failed to cancel');
    } finally {
      setCancellingTrip(false);
    }
  };

  const handleFinishTrip = () => {
    if (!activeTrip) return;
    RNAlert.alert(
      '🏁 Finish & Complete Ride',
      'Are you sure you want to end this ride? All buddies will be marked as reached destination.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Complete Ride',
          onPress: async () => {
            try {
              const rId = activeTrip._id || activeTrip.id;
              const paxSnapshot = activeTrip?.passengersList || [];
              await api.completeRide(rId);
              if (paxSnapshot.length > 0) {
                setActiveTrip(prev => prev ? ({ ...prev, status: 'completed' }) : prev);
                await enqueueRatingTargets({ rideId: rId, role: 'driver', passengers: paxSnapshot });
              } else {
                setActiveTrip(null);
                RNAlert.alert('🎉 Ride Completed', 'The trip has been completed successfully!');
              }
            } catch (err) {
              RNAlert.alert('Error', err.message || 'Failed to complete ride');
            }
          }
        }
      ]
    );
  };

  const getAddress = (loc) => {
    if (!loc) return 'Campus';
    if (typeof loc === 'string') return loc;
    return loc.address || loc.label || 'Campus Route';
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: isDark ? colors.bg : '#F4F7FA' }]} edges={['top']}>
      {/* Top Header matching Images 2 & 3 */}
      <TopHeader title="HOGO" subtitle="Find Your Match" showBack={false} highlightProfile={showOnboardingPopup && (ONBOARDING_STEPS[popupStep]?.targetKey === 'Profile')} />

      <ScrollView
        ref={scrollViewRef}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleManualRefresh}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        {/* Hey Greeting Hero Card */}
        <View style={[styles.heroCard, { backgroundColor: isDark ? '#142536' : '#FFFFFF', borderColor: isDark ? '#223A54' : '#e2e8f0' }]}>
          <View style={styles.heroGlowCircle} />
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.heroGreeting, { color: isDark ? '#F8FAFC' : '#102A43' }]}>Hey, {firstName} 👋</Text>
              <View style={styles.collegeRow}>
                <Text style={{ fontSize: 13, marginRight: 4 }}>🏫</Text>
                <Text style={[styles.heroCollege, { color: isDark ? colors.text2 : '#475569' }]} numberOfLines={1}>{collegeName}</Text>
              </View>
            </View>
          </View>
        </View>

        {/* WHAT DO YOU NEED? section */}
        <Text style={[styles.sectionLabel, { color: isDark ? colors.text2 : '#475569' }]}>WHAT DO YOU NEED?</Text>

        <View style={styles.servicesContainer}>
          {MAIN_SERVICES.map((item, idx) => {
            const isHighlighted = showOnboardingPopup && (ONBOARDING_STEPS[popupStep]?.targetKey === item.key);
            const isTourTarget = isTourActive && !showBetaDisclaimer && (tourStep === idx + 1);
            return (
              <View
                key={item.key}
                style={{ position: 'relative' }}
                onLayout={(e) => {
                  serviceCardPositions.current[item.key] = e.nativeEvent.layout.y;
                }}
              >
                {isTourTarget && (
                  <View style={styles.tourPointingRow}>
                    <Animated.View
                      style={[
                        styles.tourBikeAnimatedBadge,
                        {
                          transform: [
                            {
                              translateX: bikeAnim.interpolate({
                                inputRange: [0, 1],
                                outputRange: [0, 24],
                              }),
                            },
                          ],
                        },
                      ]}
                    >
                      <Text style={{ fontSize: 22 }}>🛵💨</Text>
                    </Animated.View>
                    <View style={styles.tourCurrentStopBadge}>
                      <Text style={styles.tourCurrentStopText}>📍 OPTION {tourStep}/4 · {item.title.toUpperCase()}</Text>
                    </View>
                  </View>
                )}
                {isHighlighted && (
                  <View style={styles.onbHighlightCardBanner}>
                    <Text style={styles.onbHighlightCardBannerText}>
                      ✨ STEP {popupStep + 1}: {item.title.toUpperCase()}
                    </Text>
                  </View>
                )}
                <TouchableOpacity
                  style={[
                    styles.serviceCard,
                    { backgroundColor: isDark ? '#142536' : '#FFFFFF', borderColor: isDark ? '#1e2533' : '#e2e8f0' },
                    isTourTarget && styles.serviceCardTourActive,
                    isHighlighted && styles.serviceCardOnbHighlighted,
                  ]}
                  onPress={() => {
                    if (isTourActive && tourStep < 4) {
                      navigateToOption(tourStep + 1);
                    }
                    if (item.key === 'SearchRides' && activeTrip && tripRole === 'driver') {
                      RNAlert.alert(
                        'Cannot Book Ride',
                        'You have already posted an active ride, so you cannot book a ride right now.',
                        [
                          { text: 'View Posted Ride', onPress: () => navigation.navigate('ProviderBookings') },
                          { text: 'OK' },
                        ]
                      );
                      return;
                    }
                    if (item.key === 'CreateRide' && activeTrip && tripRole === 'rider') {
                      RNAlert.alert(
                        'Cannot Post Ride',
                        'You currently have an active ride as a seeker. Complete or cancel your ride before posting a ride.',
                        [
                          { text: 'View My Bookings', onPress: () => navigation.navigate('MyBookings') },
                          { text: 'OK' },
                        ]
                      );
                      return;
                    }
                    navigation.navigate(item.key);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Text style={[styles.serviceTitle, { color: isDark ? '#F8FAFC' : '#102A43' }]}>{item.title}</Text>
                      {item.key === 'Community' && unreadCommunityCount > 0 && (
                        <View style={{
                          backgroundColor: isDark ? '#007F73' : '#007F73',
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          borderRadius: 10,
                          minWidth: 20,
                          alignItems: 'center',
                          justifyContent: 'center',
                          marginLeft: 4,
                        }}>
                          <Text style={{ color: isDark ? '#0B1623' : '#FFFFFF', fontSize: 11, fontWeight: '900' }}>
                            {unreadCommunityCount > 99 ? '99+' : unreadCommunityCount}
                          </Text>
                        </View>
                      )}
                    </View>
                    <Text style={[styles.serviceSub, { color: isDark ? colors.text2 : '#475569' }]}>{item.sub}</Text>
                  </View>
                  
                  {/* Clean chevron arrow when idle; animated tour bike ONLY when this card is targeted by tour */}
                  <View style={styles.serviceNavWrap}>
                    {isTourTarget ? (
                      <Animated.View
                        style={{
                          transform: [
                            {
                              translateX: bikeAnim.interpolate({
                                inputRange: [0, 0.5, 1],
                                outputRange: [0, 6, 0],
                              }),
                            },
                          ],
                        }}
                      >
                        <Text style={styles.serviceNavBike}>🛵💨</Text>
                      </Animated.View>
                    ) : (
                      <Text style={[styles.serviceChevron, { color: isDark ? '#8d98ad' : '#64748b' }]}>›</Text>
                    )}
                  </View>
                </TouchableOpacity>
              </View>
            );
          })}
        </View>



        {/* ACTIVE TRIP STATUS (Matching Image 3) */}
        {/* Active Trip Live Card (Hidden after completed or cancelled) */}
        {activeTrip && activeTrip.status !== 'completed' && activeTrip.status !== 'cancelled' && (
          <View style={styles.activeTripSection}>
            <Text style={[styles.sectionLabel, { color: isDark ? colors.text2 : '#475569' }]}>ACTIVE TRIP STATUS</Text>
            <View style={[styles.activeTripCard, { backgroundColor: isDark ? '#0c1017' : '#ffffff', borderColor: isDark ? colors.accent : '#007F73' }]}>

              {/* Seeker: Confirmed Provider and Vehicle with Fare (In place of Map) */}
              {tripRole === 'rider' && (
                <View style={{ gap: 10 }}>
                  <View style={{
                    backgroundColor: isDark ? 'rgba(0, 168, 150,0.08)' : '#fffbeb',
                    borderRadius: radius.lg,
                    borderWidth: 1.5,
                    borderColor: isDark ? 'rgba(0, 168, 150,0.3)' : '#fde047',
                    padding: 14,
                  }}>
                    <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 0.6, marginBottom: 8 }}>
                      🚗 CONFIRMED PROVIDER & VEHICLE
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <View style={{
                        width: 44,
                        height: 44,
                        borderRadius: 22,
                        backgroundColor: isDark ? '#1f293d' : '#f1f5f9',
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderWidth: 1,
                        borderColor: isDark ? colors.border : '#cbd5e1',
                      }}>
                        <Text style={{ fontSize: 20 }}>🪪</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 15, fontWeight: '800' }}>
                          🪪 USN: {getDisplayUSN(activeTrip.providerId || activeTrip.providerUsn, 'Buddy')}
                        </Text>
                        <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 12.5, marginTop: 2 }}>
                          🚘 {activeTrip.vehicleName || activeTrip.providerId?.kycDocuments?.vehicleName || 'Vehicle'} • {(activeTrip.vehicleType || 'Car').toUpperCase()}
                        </Text>
                      </View>
                      {(activeTrip.vehicleNumber || activeTrip.providerId?.kycDocuments?.vehicleNumber) ? (
                        <View style={{
                          backgroundColor: isDark ? '#000000' : '#ffffff',
                          borderWidth: 1.5,
                          borderColor: isDark ? '#334155' : '#102A43',
                          borderRadius: radius.sm,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                        }}>
                          <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 11, fontWeight: '900', letterSpacing: 0.5 }}>
                            {activeTrip.vehicleNumber || activeTrip.providerId?.kycDocuments?.vehicleNumber}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    {activeTrip.providerId?.phone && activeTrip.status !== 'completed' && activeTrip.status !== 'cancelled' ? (
                      <TouchableOpacity
                        onPress={() => Linking.openURL(`tel:${activeTrip.providerId.phone}`)}
                        activeOpacity={0.7}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: isDark ? 'rgba(255,255,255,0.08)' : '#e2e8f0' }}
                      >
                        <Text style={{ fontSize: 13 }}>📞</Text>
                        <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '700' }}>
                          Phone (Tap to call): {activeTrip.providerId.phone}
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>

                  {/* Confirmed Fare Box */}
                  <View style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    backgroundColor: isDark ? 'rgba(0, 168, 150,0.1)' : '#ecfdf5',
                    borderWidth: 1.5,
                    borderColor: isDark ? '#27C7B5' : '#10b981',
                    borderRadius: radius.md,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                  }}>
                    <View>
                      <Text style={{ color: isDark ? '#27C7B5' : '#047857', fontSize: 11, fontWeight: '800', letterSpacing: 0.5 }}>
                        💰 FARE TO PAY PROVIDER
                      </Text>
                      <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 11, marginTop: 2 }}>
                        Direct to provider via UPI or Cash
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={{ color: isDark ? '#27C7B5' : '#047857', fontSize: 20, fontWeight: '900' }}>
                        ₹{activeTrip.fare || activeTrip.seekerFare || 35}
                      </Text>
                      <Text style={{ color: isDark ? colors.text3 : '#64748b', fontSize: 10 }}>
                        {activeTrip.bookedSeats || 1} seat{(activeTrip.bookedSeats || 1) > 1 ? 's' : ''}
                      </Text>
                    </View>
                  </View>
                </View>
              )}

              {/* Provider: Assigned Buddy Card with strictly USN and Phone (In place of Map) */}
              {tripRole === 'driver' && (
                <View style={{
                  backgroundColor: isDark ? 'rgba(0,229,255,0.08)' : '#f0fdf4',
                  borderRadius: radius.lg,
                  borderWidth: 1.5,
                  borderColor: isDark ? '#00E5FF' : '#86efac',
                  padding: 14,
                }}>
                  <Text style={{ color: isDark ? '#00E5FF' : '#059669', fontSize: 11, fontWeight: '800', letterSpacing: 0.6, marginBottom: 8 }}>
                    👤 ASSIGNED BUDDY
                  </Text>
                  {(activeTrip.passengersList && activeTrip.passengersList.length > 0) ? (
                    activeTrip.passengersList.map((buddy, bIdx) => (
                      <View key={buddy.bookingId || bIdx} style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingVertical: 6,
                        borderTopWidth: bIdx > 0 ? 1 : 0,
                        borderTopColor: isDark ? 'rgba(255,255,255,0.08)' : '#e2e8f0',
                      }}>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 14, fontWeight: '800' }}>
                            🪪 USN: {buddy.usn}
                          </Text>
                          {buddy.college ? (
                            <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 11, marginTop: 2 }}>
                              🏫 {buddy.college}
                            </Text>
                          ) : null}
                        </View>
                        {buddy.phone ? (
                          <TouchableOpacity
                            onPress={() => Linking.openURL(`tel:${buddy.phone}`)}
                            activeOpacity={0.7}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 6,
                              backgroundColor: isDark ? 'rgba(0, 168, 150,0.18)' : '#E0F7F4',
                              paddingHorizontal: 12,
                              paddingVertical: 6,
                              borderRadius: radius.md,
                              borderWidth: 1,
                              borderColor: colors.accent,
                            }}
                          >
                            <Text style={{ fontSize: 12 }}>📞</Text>
                            <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '800' }}>{buddy.phone}</Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                    ))
                  ) : (
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 14, fontWeight: '800' }}>
                        🪪 USN: {activeTrip.matchedPassengerName || 'Buddy'}
                      </Text>
                      {activeTrip.matchedPassengerPhone ? (
                        <TouchableOpacity
                          onPress={() => Linking.openURL(`tel:${activeTrip.matchedPassengerPhone}`)}
                          activeOpacity={0.7}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 6,
                            backgroundColor: isDark ? 'rgba(0, 168, 150,0.18)' : '#E0F7F4',
                            paddingHorizontal: 12,
                            paddingVertical: 6,
                            borderRadius: radius.md,
                            borderWidth: 1,
                            borderColor: colors.accent,
                          }}
                        >
                          <Text style={{ fontSize: 12 }}>📞</Text>
                          <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '800' }}>{activeTrip.matchedPassengerPhone}</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  )}
                </View>
              )}

              {/* 2. Provider Section: Tap to Navigate, Trip Stops, Requests, Cancel */}
              {tripRole === 'driver' && (
                <View style={{ marginTop: 12, gap: 10 }}>
                  {/* Tap to Navigate Button */}
                  <TouchableOpacity
                    style={{
                      backgroundColor: colors.accent,
                      borderRadius: radius.md,
                      paddingVertical: 14,
                      alignItems: 'center',
                      justifyContent: 'center',
                      elevation: 3,
                    }}
                    onPress={() => navigation.navigate('LiveTracking', { rideId: activeTrip._id || activeTrip.id })}
                    activeOpacity={0.85}
                  >
                    <Text style={{ color: '#000000', fontSize: 15, fontWeight: '900', letterSpacing: 0.5 }}>
                      Tap to Navigate
                    </Text>
                  </TouchableOpacity>

                  {/* Trip Stops (Ordered Commute Route renamed) */}
                  <View style={{
                    backgroundColor: isDark ? '#101522' : '#F4F7FA',
                    borderRadius: radius.lg,
                    borderWidth: 1,
                    borderColor: isDark ? '#1e283d' : '#e2e8f0',
                    padding: 12,
                  }}>
                    <Text style={{ color: isDark ? colors.accent : '#007F73', fontSize: 11.5, fontWeight: '800', letterSpacing: 0.8, marginBottom: 8 }}>
                      📍 TRIP STOPS
                    </Text>

                    {/* Sequential Per-Seeker Pickup Flow (Seeker 1 -> Seeker 2 -> Complete Ride; no Start Ride button) */}
                    {(() => {
                      const passengers = activeTrip.passengersList || [];
                      const rId = activeTrip._id || activeTrip.id;
                      const waitingSeekers = passengers.filter(p => (p.stopStatus || 'waiting') === 'waiting');
                      const curPickup = waitingSeekers[0] || null;
                      const pNum = curPickup ? passengers.indexOf(curPickup) + 1 : 0;

                      if (curPickup) {
                        return (
                          <View style={{ gap: 8 }}>
                            {passengers.map((p, idx) => (
                              <View key={p.bookingId || idx} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 12, fontWeight: '700' }}>
                                  {idx + 1}. USN: {p.usn}
                                </Text>
                                <Text style={{
                                  color: p.stopStatus === 'picked_up' ? colors.green : (p.checklistCompleted ? colors.accent : '#38bdf8'),
                                  fontSize: 11,
                                  fontWeight: '800',
                                }}>
                                  {p.stopStatus === 'picked_up' ? '✓ Picked Up' : (p.checklistCompleted ? 'Checklist Done' : (p.riderArrived ? 'At Pickup' : 'Waiting'))}
                                </Text>
                              </View>
                            ))}

                            {!curPickup.riderArrived ? (
                              <TouchableOpacity
                                style={{
                                  backgroundColor: '#0284c7',
                                  borderRadius: radius.md,
                                  paddingVertical: 12,
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                                onPress={async () => {
                                  try {
                                    await api.markArrivedAtSeeker(rId, curPickup.bookingId);
                                    await fetchActiveTrip();
                                    RNAlert.alert('📍 Arrived at Seeker', `Arrival confirmed for Seeker ${pNum} (${curPickup.usn})! They can now complete their safety checklist.`);
                                  } catch (err) {
                                    RNAlert.alert('Error', err.message || 'Failed to update arrival status');
                                  }
                                }}
                                activeOpacity={0.85}
                              >
                                <Text style={{ color: '#ffffff', fontSize: 13.5, fontWeight: '800' }}>
                                  📍 Arrived at Seeker {pNum} Pickup (USN: {curPickup.usn})
                                </Text>
                              </TouchableOpacity>
                            ) : !curPickup.checklistCompleted ? (
                              <View style={{ backgroundColor: 'rgba(0, 168, 150,0.12)', borderWidth: 1, borderColor: colors.accent, borderRadius: radius.md, padding: 10, alignItems: 'center' }}>
                                <Text style={{ color: colors.accent, fontSize: 12.5, fontWeight: '800' }}>
                                  ⏳ Waiting for Seeker {pNum} Checklist ({curPickup.usn})
                                </Text>
                                <Text style={{ color: isDark ? colors.text2 : '#64748b', fontSize: 11, textAlign: 'center', marginTop: 2 }}>
                                  Seeker {pNum} is completing pre-ride checklist before pickup.
                                </Text>
                              </View>
                            ) : (
                              <TouchableOpacity
                                style={{
                                  backgroundColor: colors.accent,
                                  borderRadius: radius.md,
                                  paddingVertical: 12,
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                                onPress={async () => {
                                  try {
                                    await api.updateBookingStop(curPickup.bookingId, 'pickup');
                                    await fetchActiveTrip();
                                    RNAlert.alert('✓ Picked Up', `Seeker ${pNum} (USN: ${curPickup.usn}) marked as picked up.`);
                                  } catch (err) {
                                    RNAlert.alert('Error', err.message || 'Failed to mark picked up');
                                  }
                                }}
                                activeOpacity={0.85}
                              >
                                <Text style={{ color: '#ffffff', fontSize: 13.5, fontWeight: '800' }}>
                                  ✓ Picked Up Seeker {pNum} (USN: {curPickup.usn})
                                </Text>
                              </TouchableOpacity>
                            )}
                          </View>
                        );
                      }

                      return (
                        <View style={{ gap: 8 }}>
                          <Text style={{ color: colors.green, fontSize: 12.5, fontWeight: '800' }}>
                            ✓ All Seekers Picked Up — En Route to Destination
                          </Text>
                          <TouchableOpacity
                            style={{ backgroundColor: colors.green, borderRadius: radius.md, paddingVertical: 11, alignItems: 'center' }}
                            onPress={handleFinishTrip}
                            activeOpacity={0.85}
                          >
                            <Text style={{ color: '#000000', fontSize: 13, fontWeight: '800' }}>
                              🏁 Complete & Finish Ride
                            </Text>
                          </TouchableOpacity>
                        </View>
                      );
                    })()}
                  </View>

                  {/* Requests & Cancel Ride Buttons */}
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <TouchableOpacity
                      style={{
                        flex: 1,
                        backgroundColor: isDark ? '#141c2c' : '#f1f5f9',
                        borderRadius: radius.md,
                        paddingVertical: 11,
                        alignItems: 'center',
                        borderWidth: 1,
                        borderColor: isDark ? '#233047' : '#cbd5e1',
                      }}
                      onPress={() => navigation.navigate('ProviderBookings')}
                      activeOpacity={0.8}
                    >
                      <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 12.5, fontWeight: '700' }}>
                        📬 Ride Requests
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{
                        flex: 1,
                        backgroundColor: 'rgba(239,68,68,0.12)',
                        borderRadius: radius.md,
                        paddingVertical: 11,
                        alignItems: 'center',
                        borderWidth: 1,
                        borderColor: '#ef4444',
                      }}
                      onPress={handleCancelTrip}
                      activeOpacity={0.8}
                    >
                      <Text style={{ color: '#ef4444', fontSize: 12.5, fontWeight: '700' }}>
                        ❌ Cancel Ride
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}

              {/* 3. Seeker Section: My Bookings, Inline Checklist & Track */}
              {tripRole === 'rider' && (
                <View style={{ marginTop: 12, gap: 10 }}>
                  {/* Bookings shortcut button */}
                  <TouchableOpacity
                    style={{
                      backgroundColor: isDark ? colors.surface2 : '#f1f5f9',
                      borderWidth: 1.5,
                      borderColor: isDark ? colors.border : '#cbd5e1',
                      borderRadius: radius.md,
                      paddingVertical: 11,
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexDirection: 'row',
                      gap: 8,
                    }}
                    onPress={() => navigation.navigate('MyBookings')}
                    activeOpacity={0.8}
                  >
                    <Text style={{ fontSize: 16 }}>📋</Text>
                    <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 13, fontWeight: '700' }}>
                      My Bookings
                    </Text>
                  </TouchableOpacity>

                  {activeTrip.myStopStatus === 'picked_up' || activeTrip.myStopStatus === 'dropped' ? (
                    <View style={{ gap: 8 }}>
                      <View style={{ backgroundColor: 'rgba(0, 168, 150,0.12)', borderWidth: 1, borderColor: '#007F73', borderRadius: radius.md, padding: 10, alignItems: 'center' }}>
                        <Text style={{ color: '#007F73', fontSize: 12.5, fontWeight: '800' }}>🚀 Trip In Progress — En Route to Destination</Text>
                      </View>
                      <TouchableOpacity
                        style={{
                          backgroundColor: colors.accent,
                          borderRadius: radius.md,
                          paddingVertical: 13,
                          alignItems: 'center',
                          justifyContent: 'center',
                          elevation: 3,
                        }}
                        onPress={() => navigation.navigate('LiveTracking', { rideId: activeTrip._id || activeTrip.id })}
                        activeOpacity={0.85}
                      >
                        <Text style={{ color: '#000000', fontSize: 14, fontWeight: '900' }}>
                          📍 Track My Ride →
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ) : !activeTrip.seekerChecklistCompleted ? (
                    <View style={{ gap: 8 }}>
                      {activeTrip.riderReachedSeeker ? (
                        <View style={{
                          backgroundColor: isDark ? '#111827' : '#F4F7FA',
                          borderRadius: radius.lg,
                          borderWidth: 1.5,
                          borderColor: colors.accent,
                          padding: 14,
                          gap: 10,
                        }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={{ fontSize: 16 }}>🛡️</Text>
                            <Text style={{ color: colors.accent, fontSize: 13, fontWeight: '800' }}>PRE-RIDE SAFETY CHECKLIST</Text>
                          </View>
                          <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 12 }}>
                            Driver has arrived! Confirm checks below to unlock live tracking:
                          </Text>

                          {PRERIDE_CHECKLIST_ITEMS.map(item => (
                            <TouchableOpacity
                              key={item.key}
                              style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 }}
                              onPress={() => {
                                const rId = activeTrip?._id || activeTrip?.id;
                                const uid = user?._id || user?.userId || user?.id || 'user';
                                setInlineChecks(prev => {
                                  const next = { ...prev, [item.key]: !prev[item.key] };
                                  if (rId) {
                                    AsyncStorage.setItem(`@checklist_items_${rId}_${uid}`, JSON.stringify(next)).catch(() => {});
                                    DeviceEventEmitter.emit('CHECKLIST_COMPLETED', { rideId: rId, checks: next, completed: false });
                                  }
                                  return next;
                                });
                              }}
                              activeOpacity={0.8}
                            >
                              <View style={{
                                width: 22, height: 22, borderRadius: 6,
                                borderWidth: 2,
                                borderColor: inlineChecks[item.key] ? colors.green : (isDark ? colors.border : '#94a3b8'),
                                backgroundColor: inlineChecks[item.key] ? colors.green : 'transparent',
                                alignItems: 'center', justifyContent: 'center',
                              }}>
                                {inlineChecks[item.key] && <Text style={{ color: '#fff', fontSize: 12, fontWeight: '900' }}>✓</Text>}
                              </View>
                              <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 12.5, flex: 1 }}>{item.label}</Text>
                            </TouchableOpacity>
                          ))}

                          {(() => {
                            const allInlineDone = PRERIDE_CHECKLIST_ITEMS.every(c => Boolean(inlineChecks[c.key]));
                            return (
                              <TouchableOpacity
                                style={{
                                  backgroundColor: allInlineDone
                                    ? colors.accent
                                    : (isDark ? '#1f2937' : '#e2e8f0'),
                                  borderRadius: radius.md,
                                  paddingVertical: 12,
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  marginTop: 4,
                                }}
                                disabled={!allInlineDone || inlineSubmitting}
                                onPress={async () => {
                                  const rId = activeTrip._id || activeTrip.id;
                                  if (!rId) return;
                                  const uid = user?._id || user?.userId || user?.id || 'user';
                                  setInlineSubmitting(true);
                                  try {
                                    await api.submitChecklist(rId, { seekerCompleted: true, checklist: inlineChecks }).catch(() => {});
                                    await AsyncStorage.setItem(`@checklist_done_${rId}_${uid}`, 'true').catch(() => {});
                                    await AsyncStorage.setItem(`@checklist_items_${rId}_${uid}`, JSON.stringify(inlineChecks)).catch(() => {});
                                    setActiveTrip(prev => prev ? ({ ...prev, seekerChecklistCompleted: true }) : prev);
                                    DeviceEventEmitter.emit('CHECKLIST_COMPLETED', { rideId: rId, checks: inlineChecks, completed: true });
                                    DeviceEventEmitter.emit('ACTIVE_TRIP_UPDATED', { rideId: rId });
                                    RNAlert.alert('Checklist Submitted ✓', 'Safety checklist verified. You can now track your ride live!');
                                  } catch (e) {
                                    setActiveTrip(prev => prev ? ({ ...prev, seekerChecklistCompleted: true }) : prev);
                                  } finally {
                                    setInlineSubmitting(false);
                                  }
                                }}
                                activeOpacity={0.85}
                              >
                                {inlineSubmitting ? (
                                  <ActivityIndicator color={colors.btnText} size="small" />
                                ) : (
                                  <Text style={{
                                    color: allInlineDone
                                      ? colors.btnText
                                      : (isDark ? '#9ca3af' : '#64748b'),
                                    fontSize: 13.5,
                                    fontWeight: '800'
                                  }}>
                                    ✓ Submit Checklist & Unlock Ride
                                  </Text>
                                )}
                              </TouchableOpacity>
                            );
                          })()}
                        </View>
                      ) : (
                        <View style={{
                          backgroundColor: isDark ? '#121D2D' : '#ecfdf5',
                          borderRadius: radius.md,
                          borderWidth: 1,
                          borderColor: isDark ? 'rgba(39,199,181,0.35)' : '#a7f3d0',
                          padding: 12,
                          gap: 8,
                        }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text style={{ color: isDark ? '#27C7B5' : '#007F73', fontSize: 12.5, fontWeight: '800', flex: 1 }}>
                              🛵 Rider on the way to your pickup
                            </Text>
                            {pickupEta?.etaMins ? (
                              <View style={{
                                backgroundColor: isDark ? 'rgba(39,199,181,0.18)' : '#007F73',
                                paddingHorizontal: 8,
                                paddingVertical: 3,
                                borderRadius: 99,
                              }}>
                                <Text style={{ color: isDark ? '#27C7B5' : '#ffffff', fontSize: 11.5, fontWeight: '900' }}>
                                  ~{pickupEta.etaMins} min away
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          <Text style={{ color: isDark ? colors.text2 : '#334155', fontSize: 12 }}>
                            {pickupEta
                              ? `${pickupEta.distKm < 0.25 ? '📍 Rider is nearby (<250m)' : `📍 ${pickupEta.distKm.toFixed(1)} km away`} · ${pickupEta.isLiveGps ? 'Live GPS updating' : 'Estimated arrival to pickup'}`
                              : '⏳ Waiting for rider to start heading to your pickup spot...'}
                          </Text>
                          <TouchableOpacity
                            style={{
                              backgroundColor: colors.accent,
                              borderRadius: radius.sm,
                              paddingVertical: 9,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                            onPress={() => navigation.navigate('LiveTracking', { rideId: activeTrip._id || activeTrip.id })}
                            activeOpacity={0.85}
                          >
                            <Text style={{ color: '#000000', fontSize: 12.5, fontWeight: '900' }}>
                              🗺️ View Live Rider Map & ETA →
                            </Text>
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>
                  ) : (
                    /* After checklist is completed: ONLY track ride visible */
                    <TouchableOpacity
                      style={{
                        backgroundColor: colors.accent,
                        borderRadius: radius.md,
                        paddingVertical: 13,
                        alignItems: 'center',
                        justifyContent: 'center',
                        elevation: 3,
                      }}
                      onPress={() => navigation.navigate('LiveTracking', { rideId: activeTrip._id || activeTrip.id })}
                      activeOpacity={0.85}
                    >
                      <Text style={{ color: '#000000', fontSize: 14, fontWeight: '900' }}>
                        📍 Track My Ride →
                      </Text>
                    </TouchableOpacity>
                  )}

                  {/* Cancel Booking for Seeker */}
                  <TouchableOpacity
                    style={{
                      backgroundColor: 'rgba(239,68,68,0.08)',
                      borderRadius: radius.md,
                      paddingVertical: 10,
                      alignItems: 'center',
                      borderWidth: 1,
                      borderColor: 'rgba(239,68,68,0.3)',
                    }}
                    onPress={handleCancelTrip}
                    activeOpacity={0.8}
                  >
                    <Text style={{ color: '#ef4444', fontSize: 12, fontWeight: '700' }}>
                      Cancel Booking
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

            </View>
          </View>
        )}

        {/* Footer Tagline */}
        <Text style={styles.tagline}>The operating system for daily commuting in Indian cities</Text>
      </ScrollView>

      {/* ── First-Time Short Testing Version Notice ── */}
      <Modal
        visible={showBetaDisclaimer}
        transparent
        animationType="fade"
        onRequestClose={dismissBetaDisclaimer}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.disclaimerCard, { padding: 22, maxWidth: 310, alignItems: 'center', borderRadius: radius.xl }]}>
            <Text style={{ fontSize: 32, marginBottom: 8 }}>🧪</Text>
            <Text style={{ color: colors.accent, fontSize: 17, fontWeight: '800', marginBottom: 6 }}>Testing Version</Text>
            <Text style={{ color: colors.text2, fontSize: 13, textAlign: 'center', lineHeight: 18, marginBottom: 16 }}>
              This is a trial testing version of HOGO for campus evaluation.
            </Text>
            <Btn
              label="✓ Got it"
              onPress={dismissBetaDisclaimer}
              style={{ width: '100%', paddingVertical: 10 }}
            />
          </View>
        </View>
      </Modal>

      {/* ── HOGO Onboarding Pop-up Carousel (HOGO Template) ── */}
      <Modal
        visible={showOnboardingPopup && !showBetaDisclaimer}
        transparent
        animationType="fade"
        onRequestClose={handleSkipOnboarding}
      >
        <View style={styles.onbOverlay}>
          <View style={[styles.onbPop, { backgroundColor: isDark ? '#101728' : '#ffffff', borderColor: isDark ? '#1c2638' : '#e2e8f0' }]}>
            {/* Pulsing Circular Icon Container (.ic) */}
            <Animated.View style={[styles.onbIconBox, { transform: [{ scale: pulseAnim }] }]}>
              <Text style={{ fontSize: 44 }}>{ONBOARDING_STEPS[popupStep]?.icon || '🛴'}</Text>
            </Animated.View>

            {/* Step Label (.step) */}
            <Text style={styles.onbStepText}>
              STEP {popupStep + 1} OF {ONBOARDING_STEPS.length}
            </Text>

            {/* Tagline Badge */}
            {ONBOARDING_STEPS[popupStep]?.tagline ? (
              <View style={{
                backgroundColor: 'rgba(0, 168, 150, 0.12)',
                borderRadius: 6,
                paddingHorizontal: 8,
                paddingVertical: 2,
                marginBottom: 6,
                borderWidth: 1,
                borderColor: 'rgba(0, 168, 150, 0.3)',
              }}>
                <Text style={{ color: '#007F73', fontSize: 10, fontWeight: '800', letterSpacing: 1 }}>
                  {ONBOARDING_STEPS[popupStep].tagline}
                </Text>
              </View>
            ) : null}

            {/* Title & Description with entry spring transition (.ct) */}
            <Animated.View
              style={{
                opacity: stepContentAnim,
                transform: [
                  {
                    translateY: stepContentAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [12, 0],
                      extrapolate: 'clamp',
                    }),
                  },
                ],
                minHeight: 95,
                alignItems: 'center',
                width: '100%',
              }}
            >
              <Text style={[styles.onbTitle, { color: isDark ? '#F8FAFC' : '#102A43' }]}>{ONBOARDING_STEPS[popupStep]?.title}</Text>
              <Text style={[styles.onbDesc, { color: isDark ? '#8d98ad' : '#475569' }]}>{ONBOARDING_STEPS[popupStep]?.desc}</Text>
            </Animated.View>

            {/* Animated Bike Runner Track (.bw) - moves across to the very end on final step */}
            <View style={styles.onbTrackWrapper}>
              {/* Track Line (.bar) */}
              <View style={[styles.onbTrackBg, { backgroundColor: isDark ? '#1c2638' : '#e2e8f0' }]}>
                <Animated.View
                  style={[
                    styles.onbTrackFill,
                    {
                      width: progressAnim.interpolate({
                        inputRange: [0, 1],
                        outputRange: ['0%', '100%'],
                        extrapolate: 'clamp',
                      }),
                    },
                  ]}
                />
              </View>

              {/* Animated Bouncing Bike reaching 92% (end of track) on final step */}
              <Animated.View
                style={[
                  styles.onbBikeRunner,
                  {
                    left: progressAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: ['0%', '92%'],
                      extrapolate: 'clamp',
                    }),
                  },
                ]}
              >
                <Animated.View style={{ transform: [{ translateY: bikeBounceAnim }] }}>
                  <Text style={styles.onbBikeText}>🚲</Text>
                </Animated.View>
              </Animated.View>
            </View>

            {/* Controls Row (.ctl) */}
            <View style={styles.onbControlsRow}>
              {/* Skip button (or Replay on final step) */}
              <TouchableOpacity
                onPress={() => {
                  if (popupStep === ONBOARDING_STEPS.length - 1) {
                    goToStep(0);
                  } else {
                    handleSkipOnboarding();
                  }
                }}
                style={styles.onbSkipBtn}
                activeOpacity={0.7}
              >
                <Text style={[styles.onbSkipText, { color: isDark ? '#8d98ad' : '#64748b' }]}>
                  {popupStep === ONBOARDING_STEPS.length - 1 ? 'Replay ↻' : 'Skip'}
                </Text>
              </TouchableOpacity>

              {/* Right Button Group: Back and Next/Let's Ride */}
              <View style={styles.onbRightBtns}>
                {popupStep > 0 ? (
                  <TouchableOpacity
                    onPress={() => goToStep(popupStep - 1)}
                    style={[styles.onbBackBtn, { backgroundColor: isDark ? '#1a2233' : '#f1f5f9', borderColor: isDark ? '#26334a' : '#cbd5e1' }]}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.onbBackText, { color: isDark ? '#c8d4e6' : '#334155' }]}>← Back</Text>
                  </TouchableOpacity>
                ) : null}

                <TouchableOpacity
                  onPress={handleNextOnboarding}
                  style={styles.onbNextPill}
                  activeOpacity={0.85}
                >
                  <Text style={styles.onbNextPillText}>
                    {ONBOARDING_STEPS[popupStep]?.btnLabel || 'Next →'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* ── Floating Guided Tour Bar (On Dashboard when tour is active) ── */}
      {isTourActive && !showBetaDisclaimer && (
        <View style={styles.floatingTourGuide}>
          <View style={styles.floatingGuideHeader}>
            <View style={styles.floatingGuideBadge}>
              <Text style={styles.floatingGuideBadgeText}>OPTION {tourStep} OF 4</Text>
            </View>
            <Text style={styles.floatingGuideTitle} numberOfLines={1}>
              {TOUR_STEPS[tourStep - 1]?.title}
            </Text>
            <TouchableOpacity onPress={finishTour} style={styles.floatingGuideCloseBtn} activeOpacity={0.7}>
              <Text style={styles.floatingGuideCloseText}>✕</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.floatingGuideDesc} numberOfLines={2}>
            {TOUR_STEPS[tourStep - 1]?.desc}
          </Text>

          <View style={styles.floatingGuideActions}>
            {tourStep > 1 && (
              <TouchableOpacity
                style={styles.floatingGuidePrevBtn}
                onPress={() => navigateToOption(tourStep - 1)}
                activeOpacity={0.8}
              >
                <Text style={styles.floatingGuidePrevText}>‹ Prev</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity
              style={styles.floatingGuideNextBtn}
              onPress={() => {
                if (tourStep < 4) {
                  navigateToOption(tourStep + 1);
                } else {
                  finishTour();
                }
              }}
              activeOpacity={0.85}
            >
              <Text style={styles.floatingGuideNextText}>
                {tourStep < 4 ? `Ride to Option ${tourStep + 1} 🛵💨` : 'Finish Tour 🚀'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Post-Ride Rating Modal (supports single Seeker or multi-Seeker sequential queue for Provider) */}
      {(() => {
        const currentRatingTask = ratingQueue[0] || null;
        const persistPromptChoice = async (task, choiceMode) => {
          const rId = task?.rideId || activeTrip?._id || activeTrip?.id;
          const tId = task?.targetId || task?.targetUser?._id || task?.targetUser?.userId;
          if (!rId) return;
          dismissedRatingKeysRef.current.add(`${rId}:${tId || '*'}`);
          api.markRatingDismissedInSession(rId, tId);
          const localKey = `@rating_prompt_${rId}_${tId || 'all'}`;
          if (choiceMode === 'submitted' || choiceMode === 'skip') {
            AsyncStorage.setItem(`@rated_target_${rId}_${tId || 'all'}`, 'true').catch(() => {});
            AsyncStorage.setItem(localKey, JSON.stringify({ action: 'skip', count: 2 })).catch(() => {});
            if (choiceMode === 'skip' && tId) {
              api.recordRatingPromptAction({ rideId: rId, reviewedUser: tId, action: 'skip' }).catch(() => {});
            }
          } else if (choiceMode === 'later') {
            try {
              const raw = await AsyncStorage.getItem(localKey);
              const prev = raw ? JSON.parse(raw) : null;
              const alreadyRemindedOnce = Boolean(task?.isNextDayReminder || (prev?.count || 0) >= 1);
              if (alreadyRemindedOnce) {
                await AsyncStorage.setItem(localKey, JSON.stringify({ action: 'skip', count: 2 }));
              } else {
                await AsyncStorage.setItem(
                  localKey,
                  JSON.stringify({ action: 'later', count: 1, snoozedUntil: Date.now() + 24 * 60 * 60 * 1000 })
                );
              }
            } catch {}
            if (tId) {
              api.recordRatingPromptAction({ rideId: rId, reviewedUser: tId, action: 'later' }).catch(() => {});
            }
          }
        };

        const advanceQueue = (choiceMode = 'later') => {
          const resolvedMode = choiceMode === true ? 'submitted' : (choiceMode || 'later');
          if (currentRatingTask) {
            persistPromptChoice(currentRatingTask, resolvedMode);
          }
          const remaining = ratingQueue.slice(1);
          if (remaining.length > 0) {
            setRatingQueue(remaining);
            setShowRatingModal(true);
          } else {
            const doneRideId = currentRatingTask?.rideId || activeTrip?._id || activeTrip?.id;
            if (doneRideId) {
              promptedRatingRideRef.current = String(doneRideId);
              if (resolvedMode === 'submitted' || resolvedMode === 'skip') {
                AsyncStorage.setItem(`@has_rated_${doneRideId}`, 'true').catch(() => {});
                AsyncStorage.setItem(`@has_rated_ride_${doneRideId}`, 'true').catch(() => {});
              }
            }
            setHasRated(true);
            setRatingQueue([]);
            setShowRatingModal(false);
            if (activeTrip?.status === 'completed') {
              setActiveTrip(null);
            }
          }
        };
        return (
          <RatingModal
            visible={showRatingModal && Boolean(currentRatingTask?.rideId) && !showBetaDisclaimer && !showOnboardingPopup}
            rideId={currentRatingTask?.rideId}
            targetUser={currentRatingTask?.targetUser}
            targetRole={currentRatingTask?.targetRole || (tripRole === 'rider' ? 'driver' : 'buddy')}
            buddyLabel={currentRatingTask?.buddyLabel}
            onClose={() => advanceQueue('later')}
            onLater={() => advanceQueue('later')}
            onSkip={() => advanceQueue('skip')}
            onSubmitted={() => advanceQueue('submitted')}
          />
        );
      })()}

      {/* Seeker Cancellation Reason Modal */}
      <CancelReasonModal
        visible={showSeekerCancelModal}
        title="Cancel Booking"
        loading={cancellingTrip}
        onClose={() => setShowSeekerCancelModal(false)}
        onConfirm={confirmSeekerTripCancel}
      />

      {/* Floating HOGO AI Assistant Button */}
      <FloatingChatBot />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: spacing.md, paddingBottom: 36 },

  heroCard: {
    backgroundColor: '#102A43',
    borderRadius: radius.xxl,
    borderWidth: 1,
    borderColor: '#223A54',
    padding: 22,
    marginBottom: spacing.md,
    position: 'relative',
    overflow: 'hidden',
  },
  heroGlowCircle: {
    position: 'absolute',
    right: -25,
    top: -25,
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: 'rgba(0, 168, 150,0.06)',
  },
  heroGreeting: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '800',
    marginBottom: 6,
  },
  collegeRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  heroCollege: {
    color: colors.text2,
    fontSize: 14,
    fontWeight: '600',
  },

  sectionLabel: {
    color: colors.text2,
    fontSize: 10.5,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 12,
    marginTop: 4,
  },

  servicesContainer: {
    gap: 10,
    marginBottom: spacing.md,
  },
  serviceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#102A43',
    borderWidth: 1.5,
    borderColor: '#1e2533',
    borderRadius: radius.xxl,
    padding: 16,
  },
  serviceIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 14,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.05)',
  },
  serviceIcon: {
    fontSize: 20,
  },
  serviceTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '800',
    marginBottom: 3,
  },
  serviceSub: {
    color: colors.text2,
    fontSize: 12,
    lineHeight: 16,
  },
  serviceArrow: {
    color: colors.accent,
    fontSize: 18,
    fontWeight: '700',
  },
  serviceNavWrap: {
    width: 32,
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: 2,
  },
  serviceNavBike: {
    fontSize: 16,
  },
  tourBikeAnimatedBadge: {
    paddingRight: 6,
  },

  activeTripSection: {
    marginTop: spacing.sm,
    marginBottom: spacing.md,
  },
  activeTripCard: {
    backgroundColor: '#0c1017',
    borderRadius: radius.xxl,
    borderWidth: 2,
    borderColor: colors.accent,
    padding: 18,
    shadowColor: colors.accent,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
  },
  tripHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  tripStatusIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  liveGreenDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
    backgroundColor: colors.green,
  },
  tripHeaderText: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  liveBadge: {
    backgroundColor: 'rgba(0,230,118,0.15)',
    borderWidth: 1,
    borderColor: colors.green,
    borderRadius: radius.full,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  liveBadgeText: {
    color: colors.green,
    fontSize: 10,
    fontWeight: '900',
  },
  tripDateSub: {
    color: colors.text3,
    fontSize: 11,
    fontWeight: '600',
    marginLeft: 17,
    marginBottom: 12,
  },

  driverBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#131822',
    borderRadius: radius.lg,
    padding: 12,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#1e2636',
  },
  driverIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(0, 168, 150,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  driverTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '800',
  },
  driverVehicle: {
    color: colors.text2,
    fontSize: 12,
    marginTop: 2,
  },
  phoneContactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
    paddingVertical: 3,
    paddingHorizontal: 8,
    backgroundColor: 'rgba(0,230,118,0.12)',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(0,230,118,0.3)',
    alignSelf: 'flex-start',
  },
  phoneContactText: {
    color: colors.green,
    fontSize: 12,
    fontWeight: '800',
  },
  phoneCallBadge: {
    backgroundColor: colors.green,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  phoneCallBadgeText: {
    color: '#000',
    fontSize: 10,
    fontWeight: '900',
  },

  routeBox: {
    marginBottom: 14,
    paddingHorizontal: 4,
  },
  routePointRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  routeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  routeConnectingLine: {
    width: 2,
    height: 16,
    backgroundColor: '#262f40',
    marginLeft: 3,
    marginVertical: 2,
  },
  routeAddressText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },

  tripMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: '#1e2636',
    paddingTop: 12,
    marginBottom: 14,
  },
  tripMetaText: {
    color: colors.text2,
    fontSize: 12,
    fontWeight: '700',
  },
  tripCostText: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '800',
  },
  riderFareBox: {
    backgroundColor: 'rgba(0, 168, 150, 0.12)',
    borderWidth: 1.5,
    borderColor: '#007F73',
    borderRadius: radius.md,
    padding: 12,
    marginBottom: 12,
  },
  riderFareTag: {
    color: '#007F73',
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  riderFareSub: {
    color: colors.text2,
    fontSize: 11,
    marginTop: 2,
  },
  riderFareAmount: {
    color: '#007F73',
    fontSize: 22,
    fontWeight: '900',
  },

  openGpsBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.lg,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  openGpsBtnText: {
    color: '#000',
    fontSize: 14,
    fontWeight: '900',
  },

  secondaryBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  secondaryBtn: {
    flex: 1,
    backgroundColor: '#131822',
    borderWidth: 1,
    borderColor: '#1e2636',
    borderRadius: radius.md,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    color: colors.text2,
    fontSize: 12,
    fontWeight: '700',
  },

  tagline: {
    color: colors.text3,
    fontSize: 11,
    fontStyle: 'italic',
    textAlign: 'center',
    marginTop: 12,
    marginBottom: 16,
  },

  /* Modal Backdrop & Shared Styles */
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.85)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.lg,
  },

  /* Beta Disclaimer Card */
  disclaimerCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xxl,
    padding: spacing.xl,
    width: '100%',
    maxWidth: 380,
    borderWidth: 2,
    borderColor: colors.accent,
    alignItems: 'center',
  },
  disclaimerIconWrap: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: 'rgba(0, 168, 150, 0.15)',
    borderWidth: 1,
    borderColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  disclaimerBadge: {
    color: colors.accent,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    marginBottom: 4,
  },
  disclaimerTitle: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '900',
    marginBottom: 10,
    textAlign: 'center',
  },
  disclaimerBody: {
    color: colors.text2,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    marginBottom: 14,
  },
  disclaimerBulletBox: {
    backgroundColor: colors.surface2,
    borderRadius: radius.md,
    padding: 12,
    width: '100%',
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 12,
    gap: 8,
  },
  disclaimerBullet: {
    color: colors.text2,
    fontSize: 11.5,
    lineHeight: 16,
  },

  /* Guided Onboarding Banner */
  tourBannerCard: {
    backgroundColor: '#0e1622',
    borderRadius: radius.xxl,
    padding: 16,
    borderWidth: 1.5,
    borderColor: '#007F73',
    marginBottom: spacing.md,
    shadowColor: '#007F73',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 10,
    elevation: 4,
  },
  tourBannerTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  tourBannerBadge: {
    backgroundColor: 'rgba(0, 168, 150, 0.15)',
    borderWidth: 1,
    borderColor: '#007F73',
    borderRadius: radius.full,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  tourBannerBadgeText: {
    color: '#007F73',
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  tourDismissBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  tourDismissBtnText: {
    color: colors.text3,
    fontSize: 11,
    fontWeight: '700',
  },
  tourBannerTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '900',
    flex: 1,
  },
  tourBannerDesc: {
    color: colors.text2,
    fontSize: 12.5,
    lineHeight: 18,
    marginBottom: 12,
  },
  tourNavRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  tourNavPrevBtn: {
    backgroundColor: '#161d2b',
    borderWidth: 1,
    borderColor: '#30363d',
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 9,
    alignItems: 'center',
  },
  tourNavPrevText: {
    color: colors.text2,
    fontSize: 12,
    fontWeight: '700',
  },
  tourNavNextBtn: {
    flex: 1,
    backgroundColor: '#007F73',
    borderRadius: radius.md,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tourNavNextText: {
    color: '#000000',
    fontSize: 13,
    fontWeight: '900',
  },

  /* Card Pointing Row */
  tourPointingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
    paddingLeft: 4,
  },
  tourCurrentStopBadge: {
    backgroundColor: 'rgba(0, 168, 150, 0.2)',
    borderWidth: 1,
    borderColor: '#007F73',
    borderRadius: radius.full,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  tourCurrentStopText: {
    color: '#007F73',
    fontSize: 9.5,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  serviceCardTourActive: {
    borderColor: '#007F73',
    borderWidth: 2,
    backgroundColor: '#111827',
    shadowColor: '#007F73',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 5,
  },

  /* Sleek chevron arrow next to services when idle */
  serviceChevron: {
    color: '#64748b',
    fontSize: 22,
    fontWeight: '700',
    marginLeft: 6,
  },

  /* WhatsApp Style Community Unread Badge */
  whatsappBadge: {
    backgroundColor: '#25D366',
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
    minWidth: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  whatsappBadgeText: {
    color: '#000000',
    fontSize: 11,
    fontWeight: '900',
  },

  /* ── Onboarding Pop-up Modal Styles (Image 1 Aesthetic) ── */
  onboardingPopupCard: {
    backgroundColor: '#0d1522',
    borderRadius: 24,
    width: '100%',
    maxWidth: 360,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#1e385c',
    shadowColor: '#007F73',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 18,
    elevation: 8,
  },
  onboardingPopupMedia: {
    height: 125,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  onboardingPopupBadge: {
    position: 'absolute',
    top: 12,
    left: 12,
    backgroundColor: '#0288d1',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  onboardingPopupBadgeText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  onboardingPopupLiveBadge: {
    position: 'absolute',
    top: 12,
    right: 12,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: radius.full,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  onboardingPopupLiveBadgeText: {
    color: '#e0e0e0',
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  onboardingPopupBody: {
    padding: 18,
    backgroundColor: '#0b1320',
  },
  onboardingPopupTitle: {
    color: '#ffffff',
    fontSize: 18,
    fontWeight: '900',
    marginBottom: 4,
    letterSpacing: -0.2,
  },
  popupRatingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
  },
  popupRatingText: {
    color: '#007F73',
    fontSize: 12,
    fontWeight: '900',
  },
  popupCostTag: {
    color: '#38bdf8',
    fontSize: 12,
    fontWeight: '800',
  },
  onboardingPopupHighlight: {
    color: '#94a3b8',
    fontSize: 12.5,
    lineHeight: 18,
    marginBottom: 12,
  },

  /* Pop-up Bike Track Animation */
  popupBikeTrack: {
    height: 34,
    backgroundColor: '#131e30',
    borderRadius: 17,
    borderWidth: 1,
    borderColor: '#1f3350',
    justifyContent: 'center',
    paddingHorizontal: 8,
    marginBottom: 14,
    position: 'relative',
    overflow: 'hidden',
  },
  popupBikeTrackLine: {
    position: 'absolute',
    left: 10,
    right: 10,
    height: 2,
    backgroundColor: '#23395b',
    top: 16,
  },

  onboardingGoThroughBtn: {
    backgroundColor: '#007F73',
    borderRadius: radius.md,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#007F73',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 3,
    marginBottom: 12,
  },
  onboardingGoThroughBtnText: {
    color: '#000000',
    fontSize: 13.5,
    fontWeight: '900',
    letterSpacing: 0.2,
  },

  popupNavRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 4,
  },
  popupNavBtn: {
    backgroundColor: '#162235',
    borderWidth: 1,
    borderColor: '#2b3e5e',
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 6,
    minWidth: 64,
    alignItems: 'center',
  },
  popupNavBtnText: {
    color: '#c9d1d9',
    fontSize: 12,
    fontWeight: '800',
  },
  popupDotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  popupDot: {
    height: 6,
    borderRadius: 3,
  },
  popupDotActive: {
    width: 18,
    backgroundColor: '#007F73',
  },
  popupDotInactive: {
    width: 6,
    backgroundColor: '#22354e',
  },

  /* ── Floating Guided Tour Bar (Docked at bottom of dashboard during tour) ── */
  floatingTourGuide: {
    position: 'absolute',
    bottom: 24,
    left: 16,
    right: 16,
    backgroundColor: '#0d1522',
    borderRadius: 18,
    borderWidth: 1.5,
    borderColor: '#007F73',
    padding: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.4,
    shadowRadius: 12,
    elevation: 10,
    zIndex: 99,
  },
  floatingGuideHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  floatingGuideBadge: {
    backgroundColor: 'rgba(0, 168, 150, 0.2)',
    borderWidth: 1,
    borderColor: '#007F73',
    borderRadius: radius.full,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginRight: 8,
  },
  floatingGuideBadgeText: {
    color: '#007F73',
    fontSize: 9.5,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  floatingGuideTitle: {
    flex: 1,
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '900',
  },
  floatingGuideCloseBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#1b2434',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
  },
  floatingGuideCloseText: {
    color: '#8b949e',
    fontSize: 12,
    fontWeight: '800',
  },
  floatingGuideDesc: {
    color: '#94a3b8',
    fontSize: 11.5,
    lineHeight: 16,
    marginBottom: 10,
  },
  floatingGuideActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  floatingGuidePrevBtn: {
    backgroundColor: '#162235',
    borderWidth: 1,
    borderColor: '#2b3e5e',
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floatingGuidePrevText: {
    color: colors.text2,
    fontSize: 12,
    fontWeight: '800',
  },
  floatingGuideNextBtn: {
    flex: 1,
    backgroundColor: '#007F73',
    borderRadius: radius.md,
    paddingVertical: 9,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#007F73',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 2,
  },
  floatingGuideNextText: {
    color: '#000000',
    fontSize: 12.5,
    fontWeight: '900',
  },
  // Onboarding Carousel Styles (HOGO Template)
  onbOverlay: {
    flex: 1,
    backgroundColor: 'rgba(2, 4, 8, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  onbPop: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#101728',
    borderRadius: 20,
    borderWidth: 2,
    borderColor: '#1c2638',
    paddingHorizontal: 22,
    paddingTop: 24,
    paddingBottom: 20,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 20 },
    shadowOpacity: 0.6,
    shadowRadius: 30,
    elevation: 20,
  },
  onbIconBox: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: 'rgba(0, 168, 150, 0.12)',
    borderWidth: 2,
    borderColor: 'rgba(0, 168, 150, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  onbStepText: {
    color: '#007F73',
    fontSize: 11,
    letterSpacing: 2,
    fontWeight: '900',
    marginBottom: 6,
    textAlign: 'center',
  },
  onbTitle: {
    color: '#ffffff',
    fontSize: 22,
    fontWeight: '900',
    textAlign: 'center',
    marginBottom: 8,
  },
  onbDesc: {
    color: '#8d98ad',
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    paddingHorizontal: 4,
  },
  onbTrackWrapper: {
    width: '100%',
    height: 38,
    justifyContent: 'center',
    marginTop: 14,
    position: 'relative',
  },
  onbTrackBg: {
    height: 3,
    backgroundColor: '#1c2638',
    borderRadius: 3,
    overflow: 'hidden',
    width: '100%',
  },
  onbTrackFill: {
    height: '100%',
    backgroundColor: '#007F73',
  },
  onbBikeRunner: {
    position: 'absolute',
    bottom: 5,
  },
  onbBikeText: {
    fontSize: 22,
    lineHeight: 24,
    transform: [{ scaleX: -1 }], // Straighten bike emoji to face forward in direction of motion
  },
  onbControlsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    width: '100%',
    marginTop: 16,
    paddingTop: 6,
  },
  onbSkipBtn: {
    paddingVertical: 8,
    paddingHorizontal: 8,
  },
  onbSkipText: {
    color: '#8d98ad',
    fontSize: 13,
    fontWeight: '700',
  },
  onbRightBtns: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  onbBackBtn: {
    paddingVertical: 8,
    paddingHorizontal: 8,
  },
  onbBackText: {
    color: '#8d98ad',
    fontSize: 13,
    fontWeight: '700',
  },
  onbNextPill: {
    backgroundColor: '#007F73',
    borderRadius: 20,
    paddingVertical: 10,
    paddingHorizontal: 20,
    shadowColor: '#007F73',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 4,
  },
  onbNextPillText: {
    color: '#111111',
    fontSize: 13.5,
    fontWeight: '900',
    letterSpacing: 0.3,
  },
  onbHighlightCardBanner: {
    backgroundColor: '#007F73',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radius.sm,
    alignSelf: 'flex-start',
    marginBottom: 6,
  },
  onbHighlightCardBannerText: {
    color: '#000000',
    fontSize: 10.5,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  serviceCardOnbHighlighted: {
    borderColor: '#007F73',
    borderWidth: 2,
    shadowColor: '#007F73',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.5,
    shadowRadius: 14,
    elevation: 8,
    transform: [{ scale: 1.02 }],
  },
});
