import React, { useState, useEffect } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, Image,
  StyleSheet, ActivityIndicator, Alert as RNAlert, Modal, RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { Input, Btn, Alert, Card } from '../components/UI';
import FloatingChatBot from '../components/FloatingChatBot';
import SteelDustbin from '../components/SteelDustbin';
import ImageEditorModal from '../components/ImageEditorModal';
import { colors, spacing, radius } from '../theme';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../services/api';

const ROLE_LABEL  = { provider: 'Provider', seeker: 'Seeker', both: 'Provider & Seeker', admin: 'Admin' };
const KYC_COLOR   = { approved: colors.green, pending: colors.accent, rejected: colors.red, not_submitted: colors.text3, not_required: colors.text3 };

function ProfileRow({ label, value, accent, isDark }) {
  return (
    <View style={styles.profileRow}>
      <Text style={[styles.profileLabel, { color: isDark ? colors.text2 : '#475569' }]}>{label}</Text>
      <Text style={[styles.profileValue, { color: isDark ? colors.text : '#0f172a' }, accent && { color: colors.accent, fontWeight: '700' }]}>{value || '—'}</Text>
    </View>
  );
}

export default function ProfileScreen({ navigation }) {
  const { user, logout } = useAuth();
  const { theme, toggleTheme, isDark, colors: themeColors } = useTheme();
  const authUser = user;
  const [profile,      setProfile]      = useState(null);
  const [loading,      setLoading]      = useState(true);
  const [error,        setError]        = useState('');
  const [editingPhone, setEditingPhone] = useState(false);
  const [newPhone,     setNewPhone]     = useState('');
  const [phoneLoading, setPhoneLoading] = useState(false);
  const [phoneMsg,     setPhoneMsg]     = useState('');
  const [phoneError,   setPhoneError]   = useState('');
  const [editingEmergency, setEditingEmergency] = useState(false);
  const [newEmergency,     setNewEmergency]     = useState('');
  const [emergencyLoading, setEmergencyLoading] = useState(false);
  const [emergencyError,   setEmergencyError]   = useState('');
  const [emergencyContacts, setEmergencyContacts] = useState([]);
  const [ecAdding,          setEcAdding]          = useState(false);
  const [ecName,            setEcName]            = useState('');
  const [ecPhone,           setEcPhone]           = useState('');
  const [ecRelation,        setEcRelation]        = useState('Family');
  const [ecConsent,         setEcConsent]         = useState(false);
  const [ecOtpMap,          setEcOtpMap]          = useState({});
  const [ecBusyId,          setEcBusyId]          = useState(null);
  const [ecStatusMsg,       setEcStatusMsg]       = useState('');
  const [photoUri,     setPhotoUri]     = useState(user?.profilePhoto || null);
  const [stagedSelfieUri, setStagedSelfieUri] = useState(null);
  const [showSelfieEditor, setShowSelfieEditor] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Vehicle registration modal state
  const [showVehicleModal, setShowVehicleModal] = useState(false);
  const [userVehicles,     setUserVehicles]     = useState([]);
  const [vNum,             setVNum]             = useState('');
  const [vName,            setVName]            = useState('');
  const [vType,            setVType]            = useState('car');
  const [vSaving,          setVSaving]          = useState(false);
  const [vErr,             setVErr]             = useState('');
  const [completedRidesCount, setCompletedRidesCount] = useState(0);
  const [ratingsList, setRatingsList] = useState([]);

  const uId = user?._id || user?.id || user?.userId || user?.phone;
  const userVehicleKey = uId ? `@user_vehicles_${uId}` : null;

  const fetchProfileAndVehicles = async () => {
    try {
      // Clear legacy unscoped global key
      AsyncStorage.removeItem('@user_registered_vehicles_list').catch(() => {});

      const cachedVehiclesStr = await AsyncStorage.getItem(userVehicleKey).catch(() => null);
      const cachedVehicles = cachedVehiclesStr ? JSON.parse(cachedVehiclesStr) : [];

      const [pRes, vRes, bRes, rRes, ratRes] = await Promise.allSettled([
        api.getProfile(),
        api.getUserVehicles(),
        api.getMyBookings(),
        api.getMyRides(),
        api.getMyRatings(),
      ]);
      if (ratRes.status === 'fulfilled' && Array.isArray(ratRes.value)) {
        setRatingsList(ratRes.value);
      }

      const p = pRes.status === 'fulfilled' ? pRes.value : null;
      if (p) {
        setProfile(p);
        setNewPhone(p.phone || '');
        if (p.profilePhoto) setPhotoUri(p.profilePhoto);
        if (Array.isArray(p.emergencyContacts)) setEmergencyContacts(p.emergencyContacts);
      }
      api.getEmergencyContacts().then(ecRes => {
        if (Array.isArray(ecRes?.emergencyContacts)) setEmergencyContacts(ecRes.emergencyContacts);
      }).catch(() => {});

      const bDone = (bRes.status === 'fulfilled' && Array.isArray(bRes.value))
        ? bRes.value.filter(b => b.status === 'completed' || b.status === 'accepted').length
        : 0;
      const rDone = (rRes.status === 'fulfilled' && Array.isArray(rRes.value))
        ? rRes.value.filter(r => r.status === 'completed').length
        : 0;
      const calculatedRides = Math.max(p?.ridesCompleted || 0, bDone + rDone);
      setCompletedRidesCount(calculatedRides);

      const remoteVehicles = vRes.status === 'fulfilled' && Array.isArray(vRes.value) ? vRes.value : [];
      const profileVehicles = (p?.vehicles && Array.isArray(p.vehicles)) ? p.vehicles : [];

      // Merge only this user's vehicles by unique vehicleNumber
      const map = new Map();

      // If server returned vehicles, use server as authoritative
      if (remoteVehicles.length > 0 || profileVehicles.length > 0) {
        remoteVehicles.forEach(v => {
          if (v?.vehicleNumber) map.set(v.vehicleNumber.toUpperCase(), v);
        });
        profileVehicles.forEach(v => {
          if (v?.vehicleNumber) map.set(v.vehicleNumber.toUpperCase(), { ...map.get(v.vehicleNumber.toUpperCase()), ...v });
        });
      } else {
        // Fallback to user-scoped local cache only if server returned empty
        cachedVehicles.forEach(v => {
          if (v?.vehicleNumber) map.set(v.vehicleNumber.toUpperCase(), v);
        });
      }

      if (p?.kycDocuments?.vehicleNumber) {
        const kycVn = p.kycDocuments.vehicleNumber.toUpperCase();
        if (!map.has(kycVn)) {
          map.set(kycVn, {
            vehicleNumber: kycVn,
            vehicleName: p.kycDocuments.vehicleName || 'Vehicle',
            vehicleType: p.kycDocuments.vehicleType || 'car',
            status: p.kycDocuments.vehicleStatus || 'pending',
          });
        }
      }

      if (user?.kycDocuments?.vehicleNumber) {
        const uKycVn = user.kycDocuments.vehicleNumber.toUpperCase();
        if (!map.has(uKycVn)) {
          map.set(uKycVn, {
            vehicleNumber: uKycVn,
            vehicleName: user.kycDocuments.vehicleName || 'Vehicle',
            vehicleType: user.kycDocuments.vehicleType || 'car',
            status: user.kycDocuments.vehicleStatus || 'pending',
          });
        }
      }

      if (user?.vehicles && Array.isArray(user.vehicles)) {
        user.vehicles.forEach(v => {
          if (v?.vehicleNumber) map.set(v.vehicleNumber.toUpperCase(), { ...map.get(v.vehicleNumber.toUpperCase()), ...v });
        });
      }

      const merged = Array.from(map.values());
      setUserVehicles(merged);
      if (merged.length > 0) {
        AsyncStorage.setItem(userVehicleKey, JSON.stringify(merged)).catch(() => {});
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProfileAndVehicles();
  }, []);

  const handleDeleteVehicle = (vNum) => {
    RNAlert.alert(
      'Remove Vehicle',
      `Are you sure you want to remove ${vNum}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              await api.deleteUserVehicle(vNum);
              setUserVehicles(prev => prev.filter(v => (v.vehicleNumber || '').toUpperCase() !== (vNum || '').toUpperCase()));
              if (userVehicleKey) {
                const updated = userVehicles.filter(v => (v.vehicleNumber || '').toUpperCase() !== (vNum || '').toUpperCase());
                AsyncStorage.setItem(userVehicleKey, JSON.stringify(updated)).catch(() => {});
              }
              RNAlert.alert('Removed', 'Vehicle removed from your account.');
            } catch (err) {
              RNAlert.alert('Error', err.message || 'Failed to remove vehicle');
            }
          }
        }
      ]
    );
  };

  const saveProfilePhoto = async (uri) => {
    setUploadingPhoto(true);
    setPhotoUri(uri);
    try {
      await api.updateProfile({ profilePhoto: uri });
      setProfile(prev => prev ? { ...prev, profilePhoto: uri } : prev);
      const stored = await api.getUser();
      if (stored) await api.setUser({ ...stored, profilePhoto: uri });
      RNAlert.alert('✅ Selfie Updated', 'Your profile selfie has been saved successfully!');
    } catch (err) {
      console.error('Profile photo update error:', err);
      RNAlert.alert('Saved Locally', 'Photo updated on device.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleCaptureSelfie = () => {
    RNAlert.alert(
      '🤳 Profile Selfie',
      'Take a front-camera selfie or select a photo from your gallery for your commuter profile:',
      [
        {
          text: '📷 Front-Camera Selfie',
          onPress: async () => {
            try {
              const { status } = await ImagePicker.requestCameraPermissionsAsync();
              if (status !== 'granted') {
                RNAlert.alert('Permission Denied', 'Camera permission is required to take a selfie.');
                return;
              }
              const result = await ImagePicker.launchCameraAsync({
                cameraType: ImagePicker.CameraType.front,
                allowsEditing: false,
                quality: 0.7,
              });
              if (!result.canceled && result.assets && result.assets[0] && result.assets[0].uri) {
                setStagedSelfieUri(result.assets[0].uri);
                setShowSelfieEditor(true);
              }
            } catch (err) {
              RNAlert.alert('Error', err.message || 'Failed to capture selfie');
            }
          },
        },
        {
          text: '🖼️ Choose from Gallery',
          onPress: async () => {
            try {
              const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
              if (status !== 'granted') {
                RNAlert.alert('Permission Denied', 'Gallery permission is required.');
                return;
              }
              const result = await ImagePicker.launchImageLibraryAsync({
                allowsEditing: false,
                quality: 0.7,
              });
              if (!result.canceled && result.assets && result.assets[0] && result.assets[0].uri) {
                setStagedSelfieUri(result.assets[0].uri);
                setShowSelfieEditor(true);
              }
            } catch (err) {
              RNAlert.alert('Error', err.message || 'Failed to select photo');
            }
          },
        },
        { text: 'Cancel', style: 'cancel' },
      ]
    );
  };

  const handleSaveVehicle = async () => {
    setVErr('');
    if (!vNum.trim()) { setVErr('Enter vehicle registration number'); return; }
    if (!vName.trim()) { setVErr('Enter vehicle model / name'); return; }
    setVSaving(true);
    try {
      const cleanNum = vNum.trim().toUpperCase();
      const cleanName = vName.trim();

      const newEntry = {
        vehicleNumber: cleanNum,
        vehicleName: cleanName,
        vehicleType: vType,
        status: 'pending',
      };

      // Merge with existing list so previous vehicles are NEVER replaced!
      const currentList = [...userVehicles];
      const existsIdx = currentList.findIndex(v => v.vehicleNumber === cleanNum);
      let updatedList = [];
      if (existsIdx >= 0) {
        currentList[existsIdx] = { ...currentList[existsIdx], ...newEntry };
        updatedList = currentList;
      } else {
        updatedList = [...currentList, newEntry];
      }

      setUserVehicles(updatedList);
      await AsyncStorage.setItem(userVehicleKey, JSON.stringify(updatedList)).catch(() => {});

      // Sync with server
      await api.saveVehicle(newEntry).catch(() => {});

      setVNum('');
      setVName('');
      setShowVehicleModal(false);

      RNAlert.alert(
        '✅ Vehicle Submitted',
        `Vehicle ${cleanNum} (${cleanName}) submitted for admin verification. Verification will be completed within 24 hours.`,
        [{ text: 'OK' }]
      );
    } catch (e) {
      setVErr(e.message || 'Failed to submit vehicle details');
    } finally {
      setVSaving(false);
    }
  };

  const handlePhoneSave = async () => {
    setPhoneError('');
    if (!/^\d{10}$/.test(newPhone.replace(/\s/g, ''))) { setPhoneError('Enter a valid 10-digit number.'); return; }
    setPhoneLoading(true);
    try {
      const res = await api.updatePhoneNumber(newPhone.replace(/\s/g, ''));
      setProfile(p => ({ ...p, phone: res.phone, canChangePhone: false, phoneChangeCooldownDaysLeft: 90 }));
      setPhoneMsg('Phone updated successfully.');
      setEditingPhone(false);
    } catch (e) {
      setPhoneError(e.message || 'Failed to update phone.');
    } finally {
      setPhoneLoading(false);
    }
  };

  const handleAddEmergencyContact = async () => {
    setEmergencyError('');
    setEcStatusMsg('');
    const digits = ecPhone.replace(/\D/g, '').slice(-10);
    if (!ecName.trim()) { setEmergencyError('Enter contact name.'); return; }
    if (!/^[6-9]\d{9}$/.test(digits)) { setEmergencyError('Enter a valid 10-digit Indian phone number.'); return; }
    if (!ecConsent) { setEmergencyError('Please check the consent box to allow automated SOS SMS alerts.'); return; }
    setEcBusyId('add');
    try {
      const res = await api.addEmergencyContact({
        name: ecName.trim(),
        phone: digits,
        relation: ecRelation.trim() || 'Emergency',
        consentGiven: true,
      });
      if (Array.isArray(res?.emergencyContacts)) setEmergencyContacts(res.emergencyContacts);
      setEcName(''); setEcPhone(''); setEcConsent(false); setEcAdding(false);
      setEcStatusMsg('Contact added. Tap Send OTP to verify their phone number.');
    } catch (e) {
      setEmergencyError(e.message || 'Could not add emergency contact.');
    } finally {
      setEcBusyId(null);
    }
  };

  const handleSendContactOtp = async (contactId) => {
    setEmergencyError('');
    setEcStatusMsg('');
    setEcBusyId(contactId);
    try {
      const res = await api.sendEmergencyContactOtp(contactId);
      setEcOtpMap(m => ({ ...m, [contactId]: { ...(m[contactId] || {}), sent: true } }));
      setEcStatusMsg(res?.message || 'OTP sent to contact phone.');
    } catch (e) {
      setEmergencyError(e.message || 'Could not send OTP to contact.');
    } finally {
      setEcBusyId(null);
    }
  };

  const handleVerifyContactOtp = async (contactId) => {
    const code = (ecOtpMap[contactId]?.code || '').trim();
    if (code.length < 4) { setEmergencyError('Enter the verification OTP.'); return; }
    setEmergencyError('');
    setEcBusyId(contactId);
    try {
      const res = await api.verifyEmergencyContactOtp(contactId, code);
      if (Array.isArray(res?.emergencyContacts)) setEmergencyContacts(res.emergencyContacts);
      setEcOtpMap(m => { const n = { ...m }; delete n[contactId]; return n; });
      setEcStatusMsg('Emergency contact verified cleanly.');
    } catch (e) {
      setEmergencyError(e.message || 'Invalid verification OTP.');
    } finally {
      setEcBusyId(null);
    }
  };

  const handleSetPrimaryContact = async (contactId) => {
    setEcBusyId(contactId);
    try {
      const res = await api.setPrimaryEmergencyContact(contactId);
      if (Array.isArray(res?.emergencyContacts)) setEmergencyContacts(res.emergencyContacts);
    } catch (e) {
      setEmergencyError(e.message || 'Could not update primary contact.');
    } finally {
      setEcBusyId(null);
    }
  };

  const handleDeleteContact = async (contactId) => {
    setEcBusyId(contactId);
    try {
      const res = await api.deleteEmergencyContact(contactId);
      if (Array.isArray(res?.emergencyContacts)) setEmergencyContacts(res.emergencyContacts);
      setProfile(p => ({ ...p, emergencyContact: res?.emergencyContact ?? p?.emergencyContact }));
    } catch (e) {
      setEmergencyError(e.message || 'Could not remove emergency contact.');
    } finally {
      setEcBusyId(null);
    }
  };

  const handleEmergencySave = async () => {
    setEmergencyError('');
    const cleaned = newEmergency.replace(/\D/g, '').slice(0, 10);
    if (cleaned && cleaned.length !== 10) {
      setEmergencyError('Emergency contact must be exactly 10 digits.');
      return;
    }
    setEmergencyLoading(true);
    try {
      await api.updateProfile({ emergencyContact: cleaned });
      setProfile(p => ({ ...p, emergencyContact: cleaned }));
      setEditingEmergency(false);
    } catch (e) {
      setEmergencyError(e.message || 'Failed to update emergency contact.');
    } finally {
      setEmergencyLoading(false);
    }
  };

  const handleLogout = () => {
    RNAlert.alert('Sign Out', 'Are you sure you want to sign out?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign Out', style: 'destructive', onPress: logout },
    ]);
  };

  if (loading) return (
    <SafeAreaView style={[styles.safe, { backgroundColor: themeColors.bg }]} edges={['top']}>
      <ActivityIndicator color={colors.accent} style={{ marginTop: 60 }} />
    </SafeAreaView>
  );

  const p = profile;
  const initials = (p?.name || 'U').split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
  const kycColor = KYC_COLOR[p?.kycStatus] || colors.text3;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await fetchProfileAndVehicles();
              setRefreshing(false);
            }}
            tintColor={colors.accent}
          />
        }
      >
        <Alert message={error} />

        {/* Avatar hero */}
        <View style={[styles.hero, { backgroundColor: themeColors.surface, borderColor: themeColors.border }]}>
          <View style={{ alignItems: 'center', marginBottom: 12 }}>
            <TouchableOpacity
              onPress={handleCaptureSelfie}
              activeOpacity={0.8}
              style={{ position: 'relative' }}
              disabled={uploadingPhoto}
            >
              {photoUri ? (
                <Image source={{ uri: photoUri }} style={styles.avatarPhoto} />
              ) : (
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{initials}</Text>
                </View>
              )}
              <View style={styles.cameraIconBadge}>
                {uploadingPhoto ? (
                  <ActivityIndicator size="small" color="#000" />
                ) : (
                  <Text style={{ fontSize: 13 }}>📷</Text>
                )}
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={handleCaptureSelfie}
              style={styles.captureSelfieBtn}
              activeOpacity={0.8}
              disabled={uploadingPhoto}
            >
              <Text style={styles.captureSelfieBtnText}>
                {uploadingPhoto ? 'Saving Photo…' : photoUri ? '📷 Change Selfie' : '🤳 Capture Selfie'}
              </Text>
            </TouchableOpacity>
          </View>

          <Text style={[styles.name, { color: isDark ? colors.text : '#0f172a' }]}>{p?.name}</Text>
          {p?.college && <Text style={[styles.college, { color: isDark ? colors.text2 : '#475569' }]}>🏫 {p.college}</Text>}
          {completedRidesCount >= 10 && (
            <View style={styles.ratingBadgeBelowCollege}>
              <Text style={{ fontSize: 13, marginRight: 4 }}>⭐</Text>
              <Text style={{ color: colors.accent, fontSize: 13, fontWeight: '800' }}>
                {ratingsList.length > 0
                  ? (ratingsList.reduce((acc, r) => acc + (r.rating || 5), 0) / ratingsList.length).toFixed(1)
                  : (p?.rating ? Number(p.rating).toFixed(1) : '5.0')}
                {' / 5.0'}
              </Text>
              <Text style={{ color: isDark ? colors.text2 : '#64748b', fontSize: 12, marginLeft: 6 }}>
                ({completedRidesCount} rides completed)
              </Text>
            </View>
          )}
        </View>

        {/* Personal info */}
        <View style={[styles.card, { backgroundColor: themeColors.surface, borderColor: themeColors.border }]}>
          <Text style={[styles.sectionTitle, { color: themeColors.text }]}>Personal Information</Text>
          <Text style={styles.readonlyNote}>ℹ️ Contact support to change name or email.</Text>

          <ProfileRow isDark={isDark} label="Full Name"      value={p?.name} />
          <ProfileRow isDark={isDark} label="Email"          value={p?.email} />
          <ProfileRow isDark={isDark} label="USN"            value={p?.usn && p.usn.toUpperCase() !== 'STUDENT' ? p.usn : '—'} />
          <ProfileRow isDark={isDark} label="College"        value={p?.college} />
          <ProfileRow isDark={isDark} label="Gender"         value={p?.gender?.replace(/_/g, ' ')} />
          {/* Emergency Contact — editable with strict 10-digit limit */}
          <View style={[styles.profileRow, { borderBottomColor: isDark ? colors.border : '#e2e8f0' }]}>
            <Text style={[styles.profileLabel, { color: isDark ? colors.text2 : '#475569' }]}>Emergency Contact</Text>
            {editingEmergency ? (
              <View style={{ flex: 0.58, gap: 6 }}>
                <Input
                  value={newEmergency}
                  onChangeText={t => { setNewEmergency(t.replace(/\D/g, '').slice(0, 10)); setEmergencyError(''); }}
                  placeholder="10-digit number"
                  keyboardType="phone-pad"
                  maxLength={10}
                  containerStyle={{ marginBottom: 0 }}
                />
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Btn label="Save" onPress={handleEmergencySave} loading={emergencyLoading} style={{ flex: 1, paddingVertical: 6 }} />
                  <Btn label="Cancel" onPress={() => { setEditingEmergency(false); setEmergencyError(''); }} variant="outline" style={{ flex: 1, paddingVertical: 6 }} />
                </View>
                {emergencyError ? <Text style={{ color: colors.red, fontSize: 11 }}>{emergencyError}</Text> : null}
              </View>
            ) : (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flex: 0.58 }}>
                <Text style={{ color: isDark ? colors.text : '#0f172a', fontSize: 13, fontWeight: '500' }}>{p?.emergencyContact || '—'}</Text>
                <TouchableOpacity onPress={() => { setNewEmergency(p?.emergencyContact || ''); setEditingEmergency(true); }}>
                  <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '700' }}>Edit</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>

          {/* Verified Emergency Contacts (SOS Management) */}
          <View style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: isDark ? colors.border : '#e2e8f0' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <Text style={[styles.profileLabel, { color: isDark ? colors.text2 : '#475569' }]}>
                SOS Verified Contacts ({emergencyContacts.length}/5)
              </Text>
              <TouchableOpacity onPress={() => { setEcAdding(a => !a); setEmergencyError(''); setEcStatusMsg(''); }}>
                <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '800' }}>
                  {ecAdding ? '✕ Close' : '＋ Add Contact'}
                </Text>
              </TouchableOpacity>
            </View>

            {ecStatusMsg ? <Text style={{ color: colors.green, fontSize: 11, marginBottom: 6 }}>{ecStatusMsg}</Text> : null}
            {emergencyError ? <Text style={{ color: colors.red, fontSize: 11, marginBottom: 6 }}>{emergencyError}</Text> : null}

            {ecAdding && (
              <View style={{ backgroundColor: isDark ? colors.surface2 : '#f8fafc', borderRadius: radius.md, padding: 10, marginBottom: 10, gap: 8, borderWidth: 1, borderColor: isDark ? colors.border : '#cbd5e1' }}>
                <Input value={ecName} onChangeText={setEcName} placeholder="Contact Name (e.g. Mom)" containerStyle={{ marginBottom: 0 }} />
                <Input value={ecPhone} onChangeText={t => setEcPhone(t.replace(/\D/g, '').slice(0, 10))} placeholder="10-digit Mobile Number" keyboardType="phone-pad" maxLength={10} containerStyle={{ marginBottom: 0 }} />
                <Input value={ecRelation} onChangeText={setEcRelation} placeholder="Relation (e.g. Parent, Friend)" containerStyle={{ marginBottom: 0 }} />
                <TouchableOpacity onPress={() => setEcConsent(v => !v)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
                  <Text style={{ fontSize: 15 }}>{ecConsent ? '☑️' : '⬜'}</Text>
                  <Text style={{ flex: 1, fontSize: 11, color: isDark ? colors.text2 : '#475569' }}>
                    I confirm this contact consents to automated HOGO SOS SMS notifications.
                  </Text>
                </TouchableOpacity>
                <Btn label="Save Emergency Contact" onPress={handleAddEmergencyContact} loading={ecBusyId === 'add'} style={{ paddingVertical: 8 }} />
              </View>
            )}

            {emergencyContacts.length === 0 ? (
              <Text style={{ fontSize: 11, color: colors.text3 }}>No verified contacts added yet. Add a contact to enable automated SOS SMS.</Text>
            ) : (
              <View style={{ gap: 8 }}>
                {emergencyContacts.map(c => {
                  const otpState = ecOtpMap[c._id] || {};
                  return (
                    <View key={c._id} style={{ backgroundColor: isDark ? colors.surface2 : '#f8fafc', borderRadius: radius.md, padding: 10, borderWidth: 1, borderColor: c.verified ? colors.green + '55' : (isDark ? colors.border : '#cbd5e1') }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: isDark ? colors.text : '#0f172a', fontSize: 13, fontWeight: '700' }}>
                            {c.name} {c.isPrimary ? '★ Primary' : ''}
                          </Text>
                          <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 11.5 }}>
                            📞 {c.phone} · {c.relation || 'Emergency'}
                          </Text>
                        </View>
                        <Text style={{ fontSize: 10.5, fontWeight: '800', color: c.verified ? colors.green : colors.accent }}>
                          {c.verified ? '✓ Verified' : '⏳ Unverified'}
                        </Text>
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 6 }}>
                        {!c.verified && (
                          <TouchableOpacity onPress={() => handleSendContactOtp(c._id)} disabled={ecBusyId === c._id}>
                            <Text style={{ color: colors.accent, fontSize: 11.5, fontWeight: '800' }}>
                              {otpState.sent ? 'Resend OTP' : 'Send Verify OTP'}
                            </Text>
                          </TouchableOpacity>
                        )}
                        {!c.isPrimary && (
                          <TouchableOpacity onPress={() => handleSetPrimaryContact(c._id)} disabled={ecBusyId === c._id}>
                            <Text style={{ color: colors.text2, fontSize: 11.5, fontWeight: '700' }}>Set Primary</Text>
                          </TouchableOpacity>
                        )}
                        <TouchableOpacity onPress={() => handleDeleteContact(c._id)} disabled={ecBusyId === c._id}>
                          <Text style={{ color: colors.red, fontSize: 11.5, fontWeight: '700' }}>Remove</Text>
                        </TouchableOpacity>
                      </View>
                      {!c.verified && otpState.sent && (
                        <View style={{ flexDirection: 'row', gap: 6, marginTop: 8, alignItems: 'center' }}>
                          <Input
                            value={otpState.code || ''}
                            onChangeText={t => setEcOtpMap(m => ({ ...m, [c._id]: { ...(m[c._id] || {}), code: t.replace(/\D/g, '').slice(0, 6) } }))}
                            placeholder="6-digit OTP"
                            keyboardType="number-pad"
                            maxLength={6}
                            containerStyle={{ flex: 1, marginBottom: 0 }}
                          />
                          <Btn label="Verify" onPress={() => handleVerifyContactOtp(c._id)} loading={ecBusyId === c._id} style={{ paddingVertical: 8, paddingHorizontal: 12 }} />
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            )}
          </View>

          {/* Phone — editable once per 90 days */}
          <View style={[styles.profileRow, { borderBottomColor: isDark ? colors.border : '#e2e8f0' }]}>
            <Text style={[styles.profileLabel, { color: isDark ? colors.text2 : '#475569' }]}>Phone Number</Text>
            {editingPhone ? (
              <View style={{ flex: 0.58, gap: 6 }}>
                <Input
                  value={newPhone}
                  onChangeText={t => { setNewPhone(t.replace(/\D/g, '')); setPhoneError(''); }}
                  placeholder="10-digit number"
                  keyboardType="phone-pad"
                  maxLength={10}
                  containerStyle={{ marginBottom: 0 }}
                />
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Btn label="Save" onPress={handlePhoneSave} loading={phoneLoading} style={{ flex: 1, paddingVertical: 6 }} />
                  <Btn label="Cancel" onPress={() => { setEditingPhone(false); setPhoneError(''); }} variant="outline" style={{ flex: 1, paddingVertical: 6 }} />
                </View>
                {phoneError && <Text style={{ color: colors.red, fontSize: 11 }}>{phoneError}</Text>}
                {phoneMsg   && <Text style={{ color: colors.green, fontSize: 11 }}>{phoneMsg}</Text>}
              </View>
            ) : (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flex: 0.58 }}>
                <Text style={{ color: isDark ? colors.text : '#0f172a', fontSize: 13, fontWeight: '500' }}>{p?.phone || '—'}</Text>
                {p?.canChangePhone ? (
                  <TouchableOpacity onPress={() => setEditingPhone(true)}>
                    <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '700' }}>Edit</Text>
                  </TouchableOpacity>
                ) : (
                  <Text style={{ color: colors.text3, fontSize: 11 }}>
                    🔒 Editable in {p?.phoneChangeCooldownDaysLeft ?? 90}d
                  </Text>
                )}
              </View>
            )}
          </View>
        </View>

        {/* Verification */}
        <View style={[styles.card, { backgroundColor: themeColors.surface, borderColor: themeColors.border }]}>
          <Text style={[styles.sectionTitle, { color: themeColors.text }]}>Verification Status</Text>
          <ProfileRow isDark={isDark} label="KYC Status" value={p?.kycStatus?.replace(/_/g, ' ') || 'Not submitted'} />
          <View style={[styles.kycBadge, { borderColor: kycColor + '55', backgroundColor: kycColor + '15' }]}>
            <Text style={[styles.kycBadgeText, { color: kycColor }]}>
              {p?.kycStatus === 'approved' ? '✓ Verified' : p?.kycStatus === 'pending' ? '⏳ Under Review' : '⚠ Not Verified'}
            </Text>
          </View>
        </View>

        {/* ── VEHICLE DETAILS & 24-HR ADMIN REVIEW ── */}
        <View style={[styles.card, { backgroundColor: themeColors.surface, borderColor: themeColors.border }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <Text style={[styles.sectionTitle, { color: themeColors.text }]}>Vehicle Details</Text>
            <TouchableOpacity onPress={() => setShowVehicleModal(true)} style={styles.addVehicleBadgeBtn}>
              <Text style={styles.addVehicleBadgeText}>
                {(userVehicles.length > 0 || p?.kycDocuments?.vehicleNumber) ? '+ Add Another' : '+ Add Vehicle'}
              </Text>
            </TouchableOpacity>
          </View>

          {(() => {
            const list = [...userVehicles];
            if (list.length === 0 && p?.kycDocuments?.vehicleNumber) {
              list.push({
                vehicleNumber: p.kycDocuments.vehicleNumber,
                vehicleName: p.kycDocuments.vehicleName || 'Vehicle',
                vehicleType: p.kycDocuments.vehicleType || 'car',
                status: p.kycDocuments.vehicleStatus || 'pending',
              });
            }

            if (list.length === 0) {
              return (
                <View style={styles.emptyVehicleBlock}>
                  <Text style={{ fontSize: 24, marginBottom: 4 }}>🚗</Text>
                  <Text style={styles.emptyVehicleTitle}>No Vehicle Added</Text>
                  <Text style={styles.emptyVehicleSub}>
                    Add your vehicle details to offer rides to fellow students. It will be verified by admin within 24 hours.
                  </Text>
                  <Btn
                    label="🚗 + Add Vehicle Details"
                    onPress={() => setShowVehicleModal(true)}
                    style={{ marginTop: 10 }}
                  />
                </View>
              );
            }

            return (
              <View>
                {list.map((veh, idx) => {
                  const isPending = veh.status === 'pending' || p?.kycDocuments?.vehicleStatus === 'pending';
                  return (
                    <View key={idx} style={[styles.registeredVehicleCard, { backgroundColor: isDark ? "#0c1017" : "#f8fafc", borderColor: themeColors.border }, idx > 0 && { marginTop: 10 }]}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                        <View style={styles.vehicleIconCircle}>
                          <Text style={{ fontSize: 22 }}>{veh.vehicleType === 'motorcycle' ? '🏍️' : '🚗'}</Text>
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.vehicleNameHead, { color: themeColors.text }]}>
                            {veh.vehicleName || 'Vehicle'} • {(veh.vehicleType || 'Car').toUpperCase()}
                          </Text>
                          <Text style={styles.vehiclePlateHead}>{veh.vehicleNumber}</Text>
                        </View>
                        <TouchableOpacity
                          onPress={() => handleDeleteVehicle(veh.vehicleNumber)}
                          style={{ padding: 6, marginRight: 2 }}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        >
                          <SteelDustbin size={16} />
                        </TouchableOpacity>
                        <View style={[
                          styles.vehicleStatusBadge,
                          isPending
                            ? { backgroundColor: colors.accent + '22', borderColor: colors.accent }
                            : { backgroundColor: colors.green + '22', borderColor: colors.green }
                        ]}>
                          <Text style={[
                            styles.vehicleStatusBadgeText,
                            isPending ? { color: colors.accent } : { color: colors.green }
                          ]}>
                            {isPending ? '⏳ In Review' : '✓ Verified'}
                          </Text>
                        </View>
                      </View>

                      {isPending ? (
                        <View style={styles.pendingReviewNotice}>
                          <Text style={styles.pendingReviewNoticeText}>
                            ⏳ Vehicle submitted for admin verification. Verification will be done in 24 hrs.
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  );
                })}

                <Text style={[styles.vehicleLockNote, { marginTop: 10 }]}>
                  🔒 Registered vehicle details are locked for campus safety. If you need to update an existing vehicle, contact support with your new RC.
                </Text>
              </View>
            );
          })()}
        </View>

        {/* Member since */}
        {p?.createdAt && (
          <Text style={styles.memberSince}>
            Member since {new Date(p.createdAt).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}
          </Text>
        )}



        {/* Actions */}
        <Btn label="Sign Out" onPress={handleLogout} variant="danger" style={{ marginTop: 8, marginBottom: 32 }} />
      </ScrollView>

      {/* Floating HOGO AI Assistant Button */}
      <FloatingChatBot />

      {/* Modal: Add Vehicle with 24-hr Admin Review Notice */}
      <Modal visible={showVehicleModal} animationType="fade" transparent onRequestClose={() => setShowVehicleModal(false)}>
        <View style={[styles.modalOverlay, { backgroundColor: isDark ? 'rgba(0,0,0,0.8)' : 'rgba(15, 23, 42, 0.5)' }]}>
          <View style={[
            styles.modalContent,
            {
              backgroundColor: isDark ? '#141824' : '#ffffff',
              borderColor: isDark ? colors.border : '#e2e8f0',
              borderWidth: 1.5,
            }
          ]}>
            <Text style={[styles.modalTitle, { color: isDark ? '#edf0f7' : '#0f172a' }]}>🚗 Add Vehicle</Text>
            <Text style={[styles.modalSub, { color: isDark ? '#8b96b0' : '#475569' }]}>
              Enter your vehicle details. Campus admin will verify your vehicle within 24 hours.
            </Text>

            {vErr ? <Alert message={vErr} /> : null}

            <Input
              label="Vehicle Registration Number *"
              icon="🔢"
              value={vNum}
              onChangeText={t => setVNum(t.toUpperCase())}
              placeholder="e.g. KA02AB1234"
              autoCapitalize="characters"
              forceDark={isDark}
            />

            <Input
              label="Vehicle Model / Name *"
              icon="🚗"
              value={vName}
              onChangeText={setVName}
              placeholder="e.g. Honda Activa, Swift"
              autoCapitalize="words"
              forceDark={isDark}
            />

            <Text style={[styles.typeLabel, { color: isDark ? '#8b96b0' : '#475569' }]}>VEHICLE TYPE</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
              {[
                { val: 'motorcycle', label: '🏍 Bike' },
                { val: 'car',        label: '🚗 Car' },
                { val: 'suv',        label: '🚙 SUV' },
                { val: 'xuv',        label: '🛻 XUV' },
              ].map(t => {
                const isSel = vType === t.val;
                return (
                  <TouchableOpacity
                    key={t.val}
                    onPress={() => setVType(t.val)}
                    style={[
                      styles.typeChip,
                      {
                        backgroundColor: isSel
                          ? (isDark ? 'rgba(245,166,35,0.18)' : '#fef3c7')
                          : (isDark ? '#161c2a' : '#f1f5f9'),
                        borderColor: isSel
                          ? (isDark ? '#f5a623' : '#d97706')
                          : (isDark ? '#212840' : '#cbd5e1'),
                        borderWidth: isSel ? 1.5 : 1,
                      }
                    ]}
                    activeOpacity={0.7}
                  >
                    <Text style={[
                      styles.typeChipText,
                      {
                        color: isSel
                          ? (isDark ? '#f5a623' : '#b45309')
                          : (isDark ? '#8b96b0' : '#475569'),
                        fontWeight: isSel ? '800' : '600',
                      }
                    ]}>
                      {t.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={[
              styles.noticeBox24h,
              {
                backgroundColor: isDark ? 'rgba(245, 166, 35, 0.1)' : '#fffbeb',
                borderColor: isDark ? 'rgba(245, 166, 35, 0.3)' : '#fde68a',
              }
            ]}>
              <Text style={[
                styles.noticeText24h,
                { color: isDark ? '#f5a623' : '#b45309' }
              ]}>
                ⏱️ Verification will be done by admin in 24 hrs. Once approved, you can offer rides on campus.
              </Text>
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
              <Btn
                label="Submit Vehicle"
                onPress={handleSaveVehicle}
                loading={vSaving}
                style={{ flex: 1 }}
                textStyle={{ fontSize: 13 }}
              />
              <Btn
                label="Cancel"
                onPress={() => setShowVehicleModal(false)}
                variant="outline"
                style={[
                  { flex: 1 },
                  !isDark && { borderColor: '#cbd5e1' }
                ]}
                textStyle={!isDark && { color: '#0f172a' }}
              />
            </View>
          </View>
        </View>
      </Modal>
      <ImageEditorModal
        visible={showSelfieEditor}
        uri={stagedSelfieUri}
        title="Crop & Attach Photo"
        subtitle="Crop freely, rotate, or tap ✓ to save selfie"
        confirmLabel="Save ✓"
        onCancel={() => {
          setShowSelfieEditor(false);
          setStagedSelfieUri(null);
        }}
        onRetake={() => {
          setShowSelfieEditor(false);
          setStagedSelfieUri(null);
          setTimeout(() => handlePickSelfie(), 300);
        }}
        onConfirm={async (finalUri) => {
          setShowSelfieEditor(false);
          setStagedSelfieUri(null);
          await saveProfilePhoto(finalUri);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: spacing.md, paddingBottom: 48 },
  hero: {
    backgroundColor: colors.surface, borderRadius: radius.xl,
    borderWidth: 1, borderColor: colors.border, paddingVertical: 18, paddingHorizontal: 16,
    alignItems: 'center', marginBottom: 12,
  },
  avatar:     { width: 76, height: 76, borderRadius: 38, backgroundColor: colors.accentDim, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: colors.accent + '55' },
  avatarText: { color: colors.accent, fontSize: 28, fontWeight: '800' },
  avatarPhoto: { width: 76, height: 76, borderRadius: 38, borderWidth: 2, borderColor: colors.accent },
  cameraIconBadge: {
    position: 'absolute',
    bottom: -2,
    right: -2,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.surface,
  },
  captureSelfieBtn: {
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 5,
    backgroundColor: 'rgba(255,160,0,0.12)',
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.accent + '55',
  },
  captureSelfieBtnText: {
    color: colors.accent,
    fontSize: 11.5,
    fontWeight: '700',
  },
  name:    { color: colors.text,  fontSize: 20, fontWeight: '800', marginTop: 4, marginBottom: 2 },
  college: { color: colors.text2, fontSize: 13, marginBottom: 4 },
  roleBadge: { backgroundColor: colors.accentDim, borderRadius: radius.full, paddingHorizontal: 14, paddingVertical: 5, borderWidth: 1, borderColor: colors.accent + '44' },
  roleBadgeText: { color: colors.accent, fontSize: 12, fontWeight: '700' },
  card: {
    backgroundColor: colors.surface, borderRadius: radius.xl,
    borderWidth: 1, borderColor: colors.border, padding: 14, marginBottom: 12,
  },
  sectionTitle: { color: colors.text, fontSize: 15, fontWeight: '700', marginBottom: 2 },
  readonlyNote: { color: colors.text3, fontSize: 11, marginBottom: 10 },
  profileRow:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: colors.border },
  profileLabel: { color: colors.text3, fontSize: 12, fontWeight: '600', flex: 0.42 },
  profileValue: { color: colors.text2, fontSize: 13, flex: 0.58, textAlign: 'right' },
  kycBadge: { borderRadius: radius.md, borderWidth: 1, padding: 10, alignItems: 'center', marginVertical: 8 },
  kycBadgeText: { fontSize: 14, fontWeight: '700' },
  memberSince: { color: colors.text3, fontSize: 12, textAlign: 'center', marginBottom: spacing.md },

  addVehicleBadgeBtn: {
    backgroundColor: colors.accentDim,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  addVehicleBadgeText: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '800',
  },
  registeredVehicleCard: {
    backgroundColor: '#0c1017',
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    padding: 14,
    marginTop: 6,
  },
  vehicleIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.surface2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  vehicleNameHead: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '800',
  },
  vehiclePlateHead: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '900',
    letterSpacing: 1,
    marginTop: 2,
  },
  vehicleStatusBadge: {
    borderWidth: 1,
    borderRadius: radius.full,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  vehicleStatusBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  pendingReviewNotice: {
    backgroundColor: 'rgba(255,183,77,0.1)',
    borderLeftWidth: 3,
    borderLeftColor: colors.accent,
    borderRadius: 4,
    padding: 10,
    marginTop: 10,
  },
  pendingReviewNoticeText: {
    color: colors.accent,
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: '600',
  },
  addAnotherVehicleBtn: {
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: 10,
    alignItems: 'center',
    marginTop: 12,
  },
  addAnotherVehicleText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '800',
  },
  vehicleLockNote: {
    color: colors.text3,
    fontSize: 11,
    lineHeight: 15,
    marginTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 8,
  },
  emptyVehicleBlock: {
    alignItems: 'center',
    paddingVertical: 14,
  },
  emptyVehicleTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 4,
  },
  emptyVehicleSub: {
    color: colors.text3,
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 16,
    marginBottom: 4,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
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
  modalTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 4,
  },
  modalSub: {
    color: colors.text2,
    fontSize: 12.5,
    lineHeight: 17,
    marginBottom: spacing.md,
  },
  typeLabel: {
    color: colors.text2,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 8,
  },
  typeChip: {
    flex: 1,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingVertical: 8,
    alignItems: 'center',
  },
  typeChipActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentDim,
  },
  typeChipText: {
    color: colors.text2,
    fontSize: 11.5,
    fontWeight: '600',
  },
  typeChipTextActive: {
    color: colors.accent,
    fontWeight: '800',
  },
  noticeBox24h: {
    backgroundColor: 'rgba(255, 183, 77, 0.1)',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(255, 183, 77, 0.3)',
    padding: 10,
    marginBottom: 8,
  },
  noticeText24h: {
    color: colors.accent,
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: '600',
  },

  /* Rating styles */
  lockedRatingBox: {
    backgroundColor: '#0c1017',
    borderRadius: radius.lg,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  lockIconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockedRatingTitle: {
    color: colors.text,
    fontSize: 13.5,
    fontWeight: '800',
  },
  lockedRatingSub: {
    color: colors.text3,
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
  },
  progressBarTrack: {
    height: 6,
    backgroundColor: colors.surface2,
    borderRadius: 3,
    overflow: 'hidden',
    marginTop: 8,
    marginBottom: 6,
  },
  progressBarFill: {
    height: '100%',
    backgroundColor: colors.accent,
    borderRadius: 3,
  },
  progressCounterText: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
    textAlign: 'right',
  },
  unlockedRatingBox: {
    backgroundColor: '#0c1017',
    borderRadius: radius.lg,
    padding: 14,
    borderWidth: 1.5,
    borderColor: colors.accent,
  },
  ratingNumber: {
    color: colors.accent,
    fontSize: 22,
    fontWeight: '900',
  },
  ratingTotalBadge: {
    color: colors.text2,
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
  },
  unlockedBadgePill: {
    backgroundColor: 'rgba(45, 212, 160, 0.15)',
    borderWidth: 1,
    borderColor: colors.green,
    borderRadius: radius.full,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  unlockedBadgePillText: {
    color: colors.green,
    fontSize: 11,
    fontWeight: '800',
  },
  anonymousNotice: {
    color: colors.text3,
    fontSize: 10.5,
    lineHeight: 14,
    marginTop: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.06)',
    paddingTop: 6,
  },
});
