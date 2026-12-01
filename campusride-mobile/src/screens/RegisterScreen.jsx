import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity,
  KeyboardAvoidingView, Platform, StyleSheet, Modal, TextInput, FlatList,
  Alert as RNAlert, Image,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import { useAuth } from '../context/AuthContext';
import { Input, Btn, Alert, TogglePill } from '../components/UI';
import { colors, spacing, radius } from '../theme';
import { INDIAN_COLLEGES } from '../data/colleges';
import { uploadToCloudinaryWithRetry } from '../services/cloudinary';
import ImageEditorModal from '../components/ImageEditorModal';
import * as api from '../services/api';

const ROLES = [
  { value: 'seeker',   label: 'Seeker',   icon: '🔍' },
  { value: 'provider', label: 'Provider', icon: '🚗' },
  { value: 'both',     label: 'Both',     icon: '↔' },
];

const GENDERS = [
  { value: 'male',   label: 'Male',   symbol: '♂' },
  { value: 'female', label: 'Female', symbol: '♀' },
  { value: 'other',  label: 'Other',  symbol: '⚧' },
];

export default function RegisterScreen({ navigation }) {
  const { registerUser } = useAuth();
  const [step, setStep] = useState(1); // 1 = basic info, 2 = provider docs & vehicles

  const [name,     setName]     = useState('');
  const [email,    setEmail]    = useState('');
  const [phone,    setPhone]    = useState('');
  const [college,  setCollege]  = useState('');
  const [isCustomCollege, setIsCustomCollege] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm,  setConfirm]  = useState('');
  const [usn,      setUsn]      = useState('');
  const [gender,   setGender]   = useState('');
  const [role,     setRole]     = useState('both');
  const [emergency,setEmergency]= useState('');
  const [adminKey, setAdminKey] = useState('');
  const [selfieUri, setSelfieUri] = useState(null);
  const [stagedSelfieUri, setStagedSelfieUri] = useState(null);
  const [showCropModal, setShowCropModal] = useState(false);

  // College Dropdown Modal state
  const [showCollegeModal, setShowCollegeModal] = useState(false);
  const [collegeSearch,    setCollegeSearch]    = useState('');

  const [vehicles, setVehicles] = useState([
    { vehicleNumber: '', vehicleName: '', vehicleType: 'car' }
  ]);

  const [docs,      setDocs]      = useState({ license: null, collegeId: null });
  const [uploading, setUploading] = useState(false);
  const [showPass,  setShowPass]  = useState(false);
  const [showConf,  setShowConf]  = useState(false);
  const [error,     setError]     = useState('');
  const [loading,   setLoading]   = useState(false);

  // Account creation Email & Phone OTP verification state
  const [phoneOtp, setPhoneOtp] = useState('');
  const [phoneOtpSent, setPhoneOtpSent] = useState(false);
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [phoneVerifToken, setPhoneVerifToken] = useState('');
  const [phoneOtpBusy, setPhoneOtpBusy] = useState(false);
  const [phoneCooldown, setPhoneCooldown] = useState(0);

  const [emailOtp, setEmailOtp] = useState('');
  const [emailOtpSent, setEmailOtpSent] = useState(false);
  const [emailVerified, setEmailVerified] = useState(false);
  const [emailVerifToken, setEmailVerifToken] = useState('');
  const [emailOtpBusy, setEmailOtpBusy] = useState(false);
  const [emailCooldown, setEmailCooldown] = useState(0);

  useEffect(() => {
    if (phoneCooldown <= 0) return;
    const t = setTimeout(() => setPhoneCooldown(c => c - 1), 1000);
    return () => clearTimeout(t);
  }, [phoneCooldown]);

  useEffect(() => {
    if (emailCooldown <= 0) return;
    const t = setTimeout(() => setEmailCooldown(c => c - 1), 1000);
    return () => clearTimeout(t);
  }, [emailCooldown]);

  const isProvider = role === 'provider' || role === 'both';

  const [remoteColleges, setRemoteColleges] = useState(null);

  useEffect(() => {
    let active = true;
    if (showCollegeModal) {
      api.getColleges(collegeSearch)
        .then(res => {
          if (active && res) {
            const list = Array.isArray(res) ? res : (Array.isArray(res.colleges) ? res.colleges : null);
            if (list) setRemoteColleges(list);
          }
        })
        .catch(() => {});
    }
    return () => { active = false; };
  }, [showCollegeModal, collegeSearch]);

  // Filtered colleges (backend search results or local search fallback + Always available "Others" option)
  const filteredColleges = useMemo(() => {
    let list = [];
    if (remoteColleges && remoteColleges.length > 0) {
      list = [...remoteColleges];
    } else if (!collegeSearch.trim()) {
      list = [...INDIAN_COLLEGES];
    } else {
      const q = collegeSearch.toLowerCase();
      list = INDIAN_COLLEGES.filter(c =>
        c.name.toLowerCase().includes(q) ||
        c.short.toLowerCase().includes(q) ||
        c.city.toLowerCase().includes(q)
      );
    }
    // Clean "Other" option so user can select it anytime without yellow highlight
    const otherOption = {
      name: 'Other',
      short: 'OTHER',
      city: 'Tap to enter your college name',
      isOther: true,
    };
    // Ensure "Other" is only present once (at the bottom or top)
    const filteredList = list.filter(c => c.name !== 'Other' && !c.isOther);
    return [otherOption, ...filteredList];
  }, [collegeSearch, remoteColleges]);

  const addVehicleRow = () => {
    setVehicles(prev => [...prev, { vehicleNumber: '', vehicleName: '', vehicleType: 'car' }]);
  };

  const removeVehicleRow = (idx) => {
    if (vehicles.length <= 1) return;
    setVehicles(prev => prev.filter((_, i) => i !== idx));
  };

  const updateVehicleField = (idx, field, value) => {
    setVehicles(prev => {
      const next = [...prev];
      next[idx] = { ...next[idx], [field]: value };
      return next;
    });
  };

  const pickImage = async (docType) => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') { RNAlert.alert('Permission needed', 'Please allow photo access to upload documents.'); return; }
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.8 });
    if (!result.canceled && result.assets && result.assets[0]) {
      setDocs(d => ({ ...d, [docType]: result.assets[0].uri }));
    }
  };

  const takePhoto = async (docType) => {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') { RNAlert.alert('Permission needed', 'Please allow camera access.'); return; }
    const result = await ImagePicker.launchCameraAsync({ quality: 0.8 });
    if (!result.canceled && result.assets && result.assets[0]) {
      setDocs(d => ({ ...d, [docType]: result.assets[0].uri }));
    }
  };

  const showDocPicker = (docType) => {
    RNAlert.alert('Upload Document', 'Choose how to add this document', [
      { text: 'Camera',        onPress: () => takePhoto(docType) },
      { text: 'Photo Library', onPress: () => pickImage(docType) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const handleCaptureSelfie = () => {
    RNAlert.alert(
      '🤳 Live Profile Selfie (Compulsory)',
      'Front-camera selfie is strictly required to verify student identity and protect commuter safety:',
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
              if (!result.canceled && result.assets && result.assets[0]?.uri) {
                setStagedSelfieUri(result.assets[0].uri);
                setShowCropModal(true);
              }
            } catch (err) {
              RNAlert.alert('Error', err.message || 'Failed to capture selfie');
            }
          }
        },
        {
          text: '🖼️ Choose from Gallery',
          onPress: async () => {
            try {
              const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
              if (status !== 'granted') {
                RNAlert.alert('Permission Denied', 'Photo library permission is required.');
                return;
              }
              const result = await ImagePicker.launchImageLibraryAsync({
                mediaTypes: ImagePicker.MediaTypeOptions.Images,
                allowsEditing: false,
                quality: 0.7,
              });
              if (!result.canceled && result.assets && result.assets[0]?.uri) {
                setStagedSelfieUri(result.assets[0].uri);
                setShowCropModal(true);
              }
            } catch (err) {
              RNAlert.alert('Error', err.message || 'Failed to pick photo');
            }
          }
        },
        { text: 'Cancel', style: 'cancel' }
      ]
    );
  };

  const handleSendPhoneOtp = async () => {
    const cleanPhone = phone.replace(/\D/g, '');
    if (cleanPhone.length !== 10) {
      setError('Enter a valid 10-digit mobile number first');
      return;
    }
    setError('');
    setPhoneOtpBusy(true);
    try {
      const res = await api.sendRegPhoneOtp(cleanPhone);
      setPhoneOtpSent(true);
      setPhoneCooldown(res?.cooldownSec || 60);
      RNAlert.alert('OTP Sent', res?.message || 'Phone verification OTP sent via SMS.');
    } catch (err) {
      setError(err.message || 'Could not send phone OTP');
    } finally {
      setPhoneOtpBusy(false);
    }
  };

  const handleVerifyPhoneOtp = async () => {
    if (phoneOtp.trim().length < 4) {
      setError('Enter the OTP received on your phone');
      return;
    }
    setError('');
    setPhoneOtpBusy(true);
    try {
      const res = await api.verifyRegPhoneOtp(phone.replace(/\D/g, ''), phoneOtp.trim());
      if (res?.verified && res?.phoneVerificationToken) {
        setPhoneVerified(true);
        setPhoneVerifToken(res.phoneVerificationToken);
      } else {
        setError('Phone OTP verification failed');
      }
    } catch (err) {
      setError(err.message || 'Invalid phone OTP');
    } finally {
      setPhoneOtpBusy(false);
    }
  };

  const handleSendEmailOtp = async () => {
    const cleanEmail = email.trim().toLowerCase();
    if (!/\S+@\S+\.\S+/.test(cleanEmail)) {
      setError('Enter a valid college email first');
      return;
    }
    setError('');
    setEmailOtpBusy(true);
    try {
      const res = await api.sendRegEmailOtp(cleanEmail, college.trim(), role);
      setEmailOtpSent(true);
      setEmailCooldown(res?.cooldownSec || 60);
      RNAlert.alert('OTP Sent', res?.message || 'Email verification OTP sent to your college email.');
    } catch (err) {
      setError(err.message || 'Could not send email OTP');
    } finally {
      setEmailOtpBusy(false);
    }
  };

  const handleVerifyEmailOtp = async () => {
    if (emailOtp.trim().length < 4) {
      setError('Enter the OTP received on your email');
      return;
    }
    setError('');
    setEmailOtpBusy(true);
    try {
      const res = await api.verifyRegEmailOtp(email.trim().toLowerCase(), emailOtp.trim());
      if (res?.verified && res?.emailVerificationToken) {
        setEmailVerified(true);
        setEmailVerifToken(res.emailVerificationToken);
      } else {
        setError('Email OTP verification failed');
      }
    } catch (err) {
      setError(err.message || 'Invalid email OTP');
    } finally {
      setEmailOtpBusy(false);
    }
  };

  const validateStep1 = () => {
    if (!name.trim())     return 'Full name is required';
    if (!phone.trim())    return 'Phone number is required';
    if (!phoneVerified || !phoneVerifToken) return 'Please verify your phone number with OTP before creating account';
    if (!email.trim())    return 'College email is required';
    if (!/\S+@\S+\.\S+/.test(email)) return 'Enter a valid college email';
    if (!emailVerified || !emailVerifToken) return 'Please verify your college email with OTP before creating account';
    if (!college.trim() && role !== 'admin') return 'College / University is required';
    if (password.length < 6) return 'Password must be at least 6 characters';
    if (password !== confirm) return 'Passwords do not match';
    if (!gender)          return 'Please select your gender';
    if (emergency.trim() && emergency.trim().length !== 10) return 'Emergency contact must be exactly 10 digits';
    if (role === 'admin') return 'Administrative accounts cannot be created from the mobile app.';
    if (role !== 'admin') {
      if (!selfieUri)      return 'Selfie capture is compulsory. Please take a live selfie using front camera.';
      if (!docs.collegeId) return 'College ID Card photo is compulsory. Please upload.';
    }
    return null;
  };

  const handleNext = () => {
    const err = validateStep1();
    if (err) { setError(err); return; }
    setError('');
    submit(docs);
  };

  const submit = async (kycDocs = {}) => {
    setLoading(true);
    setError('');
    try {
      const uploadedDocs = {};
      const regUploadTokens = {};
      setUploading(true);
      // Profile photo stays separate from private KYC document storage
      if (selfieUri) uploadedDocs.profilePhoto = await uploadToCloudinaryWithRetry(selfieUri);
      if (kycDocs && kycDocs.license) {
        const licRes = await api.uploadRegistrationKycDocument(kycDocs.license, 'drivingLicense');
        uploadedDocs.drivingLicense = licRes.storedRef;
        if (licRes.regUploadToken) regUploadTokens.drivingLicense = licRes.regUploadToken;
      }
      if (kycDocs && kycDocs.collegeId) {
        const idRes = await api.uploadRegistrationKycDocument(kycDocs.collegeId, 'collegeIdCard');
        uploadedDocs.collegeIdCard = idRes.storedRef;
        if (idRes.regUploadToken) regUploadTokens.collegeIdCard = idRes.regUploadToken;
      }
      setUploading(false);

      const validVehicles = vehicles
        .filter(v => v.vehicleNumber && v.vehicleNumber.trim())
        .map(v => ({
          vehicleNumber: v.vehicleNumber.trim().toUpperCase(),
          vehicleName:   v.vehicleName.trim() || 'Vehicle',
          vehicleType:   v.vehicleType || 'car',
          status:        'pending',
        }));

      const primaryVehicle = validVehicles[0] || null;

      await registerUser({
        name: name.trim(), email: email.trim().toLowerCase(),
        phone: phone.trim(), college: college.trim(),
        isCustomCollege: Boolean(isCustomCollege),
        password, role, usn: usn.trim() || 'STUDENT', gender,
        emergencyContact: emergency.trim(),
        profilePhoto: uploadedDocs.profilePhoto || null,
        ...(role === 'admin' && { adminKey }),
        ...(primaryVehicle ? {
          vehicleNumber:  primaryVehicle.vehicleNumber,
          vehicleName:    primaryVehicle.vehicleName,
          vehicleType:    primaryVehicle.vehicleType,
          vehicles:       validVehicles,
        } : {}),
        drivingLicense: uploadedDocs.drivingLicense || null,
        collegeIdCard:  uploadedDocs.collegeIdCard || null,
        regUploadTokens,
        emailVerificationToken: emailVerifToken,
        phoneVerificationToken: phoneVerifToken,
      });

      await AsyncStorage.setItem('@show_onboarding_carousel', 'true').catch(() => {});

      if (validVehicles.length > 0 && phone) {
        AsyncStorage.setItem(`@user_vehicles_${phone.trim()}`, JSON.stringify(validVehicles)).catch(() => {});
      }
    } catch (err) {
      setError(err.message || 'Registration failed');
    } finally {
      setLoading(false);
      setUploading(false);
    }
  };

  const handleSubmitWithDocs = () => submit(docs);
  const handleSkipDocs = () => submit({});

  // ── Step 1: Basic Info (Pixel-perfect matching Image 1) ──────
  if (step === 1) return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <TouchableOpacity onPress={() => navigation.goBack()} style={{ marginBottom: 14 }}>
            <Text style={{ color: colors.text2, fontSize: 14 }}>← Back to Login</Text>
          </TouchableOpacity>

          <Text style={styles.title}>Create account</Text>
          <Text style={styles.subtitle}>Join thousands of campus commuters</Text>

          {/* Mandatory Selfie Capture Card */}
          <View style={[styles.selfieCard, selfieUri ? styles.selfieCardCaptured : styles.selfieCardPending]}>
            <TouchableOpacity onPress={handleCaptureSelfie} style={[styles.selfieAvatarWrap, selfieUri && styles.selfieAvatarWrapCaptured]} activeOpacity={0.8}>
              {selfieUri ? (
                <Image source={{ uri: selfieUri }} style={styles.selfieAvatarImage} />
              ) : (
                <View style={styles.selfiePlaceholder}>
                  <Text style={{ fontSize: 28 }}>🤳</Text>
                </View>
              )}
              <View style={[styles.selfieCameraBadge, selfieUri && { backgroundColor: colors.green }]}>
                <Text style={{ fontSize: 11 }}>{selfieUri ? '✓' : '📷'}</Text>
              </View>
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                <Text style={styles.selfieTitle}>Profile Selfie *</Text>
                <View style={[styles.selfieStatusBadge, selfieUri ? styles.selfieStatusBadgeDone : styles.selfieStatusBadgeReq]}>
                  <Text style={[styles.selfieStatusBadgeText, selfieUri ? { color: colors.green } : { color: '#f5a623' }]}>
                    {selfieUri ? '✓ CAPTURED' : 'MANDATORY'}
                  </Text>
                </View>
              </View>
              <Text style={styles.selfieSubtitle}>
                {selfieUri ? 'Selfie saved! Tap if you wish to retake.' : 'Front-camera selfie is strictly compulsory to verify commuter identity.'}
              </Text>
              <TouchableOpacity onPress={handleCaptureSelfie} style={[styles.selfieBtn, selfieUri && styles.selfieBtnCaptured]} activeOpacity={0.8}>
                <Text style={[styles.selfieBtnText, selfieUri && { color: colors.green }]}>
                  {selfieUri ? '📷 Retake Selfie' : '🤳 Capture Selfie (Front Camera)'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          <Alert message={error} />

          {/* Row 1: Full Name & Phone + OTP Verification */}
          <View style={styles.twoColRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>FULL NAME *</Text>
              <TextInput
                style={styles.textInput}
                value={name}
                onChangeText={setName}
                placeholder="Full Name (as per ID)"
                placeholderTextColor={colors.text3}
                autoCapitalize="words"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>PHONE *</Text>
              <TextInput
                style={[styles.textInput, phoneVerified && { borderColor: colors.green }]}
                value={phone}
                onChangeText={t => {
                  setPhone(t.replace(/\D/g, ''));
                  setPhoneVerified(false);
                  setPhoneVerifToken('');
                  setPhoneOtpSent(false);
                  setPhoneOtp('');
                }}
                placeholder="10-digit mobile number"
                placeholderTextColor={colors.text3}
                keyboardType="phone-pad"
                maxLength={10}
              />
            </View>
          </View>

          {/* Phone OTP Verification Bar */}
          <View style={{ marginBottom: 12, backgroundColor: '#111620', borderRadius: radius.md, borderWidth: 1, borderColor: phoneVerified ? colors.green : '#262d3d', padding: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <Text style={{ color: phoneVerified ? colors.green : colors.text2, fontSize: 12, fontWeight: '700', flex: 1 }}>
                {phoneVerified ? '✓ Phone Number Verified via OTP' : '📱 Verify Phone Number via SMS OTP'}
              </Text>
              {!phoneVerified && (
                <TouchableOpacity
                  onPress={handleSendPhoneOtp}
                  disabled={phoneOtpBusy || phoneCooldown > 0}
                  style={{ backgroundColor: phoneCooldown > 0 ? '#1f2937' : colors.accent, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.sm }}
                >
                  <Text style={{ color: phoneCooldown > 0 ? colors.text3 : '#000', fontSize: 11, fontWeight: '800' }}>
                    {phoneCooldown > 0 ? `Resend (${phoneCooldown}s)` : (phoneOtpSent ? 'Resend OTP' : 'Send OTP')}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
            {phoneOtpSent && !phoneVerified && (
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, alignItems: 'center' }}>
                <TextInput
                  style={[styles.textInput, { flex: 1, paddingVertical: 8 }]}
                  value={phoneOtp}
                  onChangeText={t => setPhoneOtp(t.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Enter 6-digit SMS OTP"
                  placeholderTextColor={colors.text3}
                  keyboardType="number-pad"
                  maxLength={6}
                />
                <TouchableOpacity
                  onPress={handleVerifyPhoneOtp}
                  disabled={phoneOtpBusy}
                  style={{ backgroundColor: colors.green, paddingHorizontal: 14, paddingVertical: 10, borderRadius: radius.md }}
                >
                  <Text style={{ color: '#000', fontSize: 12, fontWeight: '800' }}>Verify</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>

          {/* Row 2: College Email & College USN */}
          <View style={styles.twoColRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>COLLEGE EMAIL *</Text>
              <TextInput
                style={[styles.textInput, emailVerified && { borderColor: colors.green }]}
                value={email}
                onChangeText={t => {
                  setEmail(t);
                  setEmailVerified(false);
                  setEmailVerifToken('');
                  setEmailOtpSent(false);
                  setEmailOtp('');
                }}
                placeholder="you@college.edu"
                placeholderTextColor={colors.text3}
                keyboardType="email-address"
                autoCapitalize="none"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>COLLEGE USN *</Text>
              <TextInput
                style={styles.textInput}
                value={usn}
                onChangeText={t => setUsn(t.toUpperCase().replace(/\s/g, ''))}
                placeholder="e.g. 1RN21CS045"
                placeholderTextColor={colors.text3}
                autoCapitalize="characters"
                maxLength={15}
              />
            </View>
          </View>

          {/* College Email OTP Verification Bar */}
          <View style={{ marginBottom: 12, backgroundColor: '#111620', borderRadius: radius.md, borderWidth: 1, borderColor: emailVerified ? colors.green : '#262d3d', padding: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <Text style={{ color: emailVerified ? colors.green : colors.text2, fontSize: 12, fontWeight: '700', flex: 1 }}>
                {emailVerified ? '✓ College Email Verified via OTP' : '📧 Verify College Email via OTP'}
              </Text>
              {!emailVerified && (
                <TouchableOpacity
                  onPress={handleSendEmailOtp}
                  disabled={emailOtpBusy || emailCooldown > 0}
                  style={{ backgroundColor: emailCooldown > 0 ? '#1f2937' : colors.accent, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.sm }}
                >
                  <Text style={{ color: emailCooldown > 0 ? colors.text3 : '#000', fontSize: 11, fontWeight: '800' }}>
                    {emailCooldown > 0 ? `Resend (${emailCooldown}s)` : (emailOtpSent ? 'Resend OTP' : 'Send OTP')}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
            {emailOtpSent && !emailVerified && (
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, alignItems: 'center' }}>
                <TextInput
                  style={[styles.textInput, { flex: 1, paddingVertical: 8 }]}
                  value={emailOtp}
                  onChangeText={t => setEmailOtp(t.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Enter 6-digit Email OTP"
                  placeholderTextColor={colors.text3}
                  keyboardType="number-pad"
                  maxLength={6}
                />
                <TouchableOpacity
                  onPress={handleVerifyEmailOtp}
                  disabled={emailOtpBusy}
                  style={{ backgroundColor: colors.green, paddingHorizontal: 14, paddingVertical: 10, borderRadius: radius.md }}
                >
                  <Text style={{ color: '#000', fontSize: 12, fontWeight: '800' }}>Verify</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>

          {/* Row 3: College / University Dropdown & Emergency Contact */}
          <View style={styles.twoColRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>COLLEGE / UNIVERSITY *</Text>
              <TouchableOpacity
                style={[styles.textInput, styles.dropdownInput]}
                onPress={() => setShowCollegeModal(true)}
                activeOpacity={0.8}
              >
                <Text style={(college || isCustomCollege) ? styles.dropdownTextActive : styles.dropdownTextPlaceholder} numberOfLines={1}>
                  {isCustomCollege ? 'Other' : (college || 'Search your college or ...')}
                </Text>
                <Text style={{ color: colors.text3, fontSize: 12 }}>▼</Text>
              </TouchableOpacity>
              {isCustomCollege && (
                <TextInput
                  style={[styles.textInput, { marginTop: 6 }, !college.trim() && { borderColor: colors.accent }]}
                  value={college}
                  onChangeText={setCollege}
                  placeholder="Enter your college name..."
                  placeholderTextColor={colors.text3}
                  autoFocus={!college.trim()}
                />
              )}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>EMERGENCY CONTACT</Text>
              <TextInput
                style={styles.textInput}
                value={emergency}
                onChangeText={t => setEmergency(t.replace(/\D/g, '').slice(0, 10))}
                placeholder="10-digit emergency number"
                placeholderTextColor={colors.text3}
                keyboardType="phone-pad"
                maxLength={10}
              />
            </View>
          </View>

          {/* Row 4: Gender Selection Grid */}
          <View style={styles.fieldBlock}>
            <Text style={styles.label}>GENDER <Text style={{ color: colors.accent, fontSize: 10 }}>(USED FOR SAFETY MATCHING)</Text></Text>
            <View style={styles.genderGrid}>
              {GENDERS.map(g => (
                <TouchableOpacity
                  key={g.value}
                  onPress={() => setGender(g.value)}
                  style={[styles.genderBox, gender === g.value && styles.genderBoxActive]}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.genderSymbol, gender === g.value && styles.genderSymbolActive]}>{g.symbol}</Text>
                  <Text style={[styles.genderLabel, gender === g.value && styles.genderLabelActive]} numberOfLines={1}>{g.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>

          {/* Row 5: Password */}
          <View style={styles.fieldBlock}>
            <Text style={styles.label}>PASSWORD *</Text>
            <View style={styles.passInputWrapper}>
              <Text style={{ fontSize: 14, marginRight: 8 }}>🔒</Text>
              <TextInput
                style={styles.passInput}
                value={password}
                onChangeText={setPassword}
                placeholder="Min. 6 characters"
                placeholderTextColor={colors.text3}
                secureTextEntry={!showPass}
                autoCorrect={false}
                autoCapitalize="none"
                spellCheck={false}
                textContentType="none"
                autoComplete="off"
              />
              <TouchableOpacity
                onPress={() => setShowPass(s => !s)}
                style={styles.passToggleBtn}
                activeOpacity={0.7}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              >
                <Text style={{ fontSize: 16 }}>{showPass ? '🙈' : '👁️'}</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Row 6: Confirm Password */}
          <View style={styles.fieldBlock}>
            <Text style={styles.label}>CONFIRM PASSWORD *</Text>
            <View style={styles.passInputWrapper}>
              <Text style={{ fontSize: 14, marginRight: 8 }}>🔒</Text>
              <TextInput
                style={styles.passInput}
                value={confirm}
                onChangeText={setConfirm}
                placeholder="Re-enter password"
                placeholderTextColor={colors.text3}
                secureTextEntry={!showConf}
                autoCorrect={false}
                autoCapitalize="none"
                spellCheck={false}
                textContentType="none"
                autoComplete="off"
              />
              <TouchableOpacity
                onPress={() => setShowConf(s => !s)}
                style={styles.passToggleBtn}
                activeOpacity={0.7}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              >
                <Text style={{ fontSize: 16 }}>{showConf ? '🙈' : '👁️'}</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Provider Vehicle Details & Vehicle Type */}
          <View style={styles.providerCard}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 0.8 }}>
                🚗 VEHICLE DETAILS
              </Text>
            </View>

            <View style={styles.twoColRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>VEHICLE NUMBER</Text>
                <TextInput
                  style={styles.textInput}
                  value={(vehicles[0] && vehicles[0].vehicleNumber) || ''}
                  onChangeText={t => updateVehicleField(0, 'vehicleNumber', t.toUpperCase())}
                  placeholder="KA01AB1234"
                  placeholderTextColor={colors.text3}
                  autoCapitalize="characters"
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>VEHICLE NAME</Text>
                <TextInput
                  style={styles.textInput}
                  value={(vehicles[0] && vehicles[0].vehicleName) || ''}
                  onChangeText={t => updateVehicleField(0, 'vehicleName', t)}
                  placeholder="Activa, Swift..."
                  placeholderTextColor={colors.text3}
                  autoCapitalize="words"
                />
              </View>
            </View>

            {/* Vehicle Type Selection Chips */}
            <Text style={[styles.label, { marginTop: 4, marginBottom: 8 }]}>VEHICLE TYPE</Text>
            <View style={styles.vChipsGrid}>
              {[
                { type: 'motorcycle', label: '🏍️ Bike' },
                { type: 'car',        label: '🚗 Car' },
                { type: 'suv',        label: '🚙 SUV' },
                { type: 'xuv',        label: '🛻 XUV' },
              ].map(vt => {
                const isSel = ((vehicles[0] && vehicles[0].vehicleType) || 'car') === vt.type;
                return (
                  <TouchableOpacity
                    key={vt.type}
                    onPress={() => updateVehicleField(0, 'vehicleType', vt.type)}
                    style={[styles.vChip, isSel && styles.vChipActive]}
                    activeOpacity={0.8}
                  >
                    <Text style={[styles.vChipText, isSel && styles.vChipTextActive]}>{vt.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Compulsory KYC Documents */}
            <Text style={[styles.label, { marginTop: 12, marginBottom: 8 }]}>VERIFICATION DOCUMENTS (COMPULSORY)</Text>
            <DocUploadRow label="Driving License (Required for Providers)" icon="🚘" onUpload={() => showDocPicker('license')} uri={docs.license} />
            <DocUploadRow label="College ID Card *" icon="🎓" onUpload={() => showDocPicker('collegeId')} uri={docs.collegeId} />
          </View>

          <Btn
            label="Create account"
            onPress={handleNext}
            loading={loading || uploading}
            style={{ marginTop: spacing.md }}
          />

          <View style={{ flexDirection: 'row', justifyContent: 'center', marginTop: spacing.md, marginBottom: 20 }}>
            <Text style={{ color: colors.text2, fontSize: 14 }}>Already have an account? </Text>
            <TouchableOpacity onPress={() => navigation.navigate('Login')}>
              <Text style={{ color: colors.accent, fontSize: 14, fontWeight: '700' }}>Sign In →</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* College Dropdown Search Modal — Search bar permanently pinned at top above keyboard */}
      <Modal visible={showCollegeModal} animationType="slide" transparent onRequestClose={() => setShowCollegeModal(false)}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <View style={[styles.collegeModalBox, { flex: 1, maxHeight: '88%', marginTop: Platform.OS === 'android' ? 24 : 54 }]}>
            <View style={styles.collegeModalHeader}>
              <Text style={styles.collegeModalTitle}>🏫 Select Your College</Text>
              <TouchableOpacity onPress={() => setShowCollegeModal(false)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Text style={{ color: colors.accent, fontSize: 16, fontWeight: '700' }}>✕ Close</Text>
              </TouchableOpacity>
            </View>

            {/* Pinned Search Input at the top */}
            <View style={{ marginBottom: 12 }}>
              <TextInput
                style={styles.collegeSearchInput}
                value={collegeSearch}
                onChangeText={setCollegeSearch}
                placeholder="🔍 Search college name, short code or city..."
                placeholderTextColor={colors.text3}
                autoCorrect={false}
                autoCapitalize="none"
              />
            </View>

            <FlatList
              data={filteredColleges}
              keyExtractor={(item, index) => (item.name || 'col') + index}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={true}
              style={{ flex: 1 }}
              contentContainerStyle={{ paddingBottom: 30 }}
              nestedScrollEnabled={true}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[
                    styles.collegeItem,
                    !isCustomCollege && college === item.name && styles.collegeItemActive,
                  ]}
                  onPress={() => {
                    if (item.isOther) {
                      setIsCustomCollege(true);
                      setCollege(collegeSearch.trim() || '');
                    } else {
                      setIsCustomCollege(false);
                      setCollege(item.name);
                    }
                    setShowCollegeModal(false);
                    setCollegeSearch('');
                  }}
                >
                  <Text style={[styles.collegeItemName, !isCustomCollege && college === item.name && { color: colors.accent, fontWeight: '800' }]}>
                    {item.name}
                  </Text>
                  <Text style={styles.collegeItemCity}>
                    {item.isOther ? 'Tap to enter your college name' : `📍 ${item.city} (${item.short})`}
                  </Text>
                </TouchableOpacity>
              )}
              ListEmptyComponent={
                <View style={{ padding: 16, alignItems: 'center' }}>
                  <Text style={{ color: colors.text2, fontSize: 13, marginBottom: 8 }}>College not found?</Text>
                  <TouchableOpacity
                    style={styles.customCollegeBtn}
                    onPress={() => {
                      setIsCustomCollege(true);
                      setCollege(collegeSearch.trim());
                      setShowCollegeModal(false);
                      setCollegeSearch('');
                    }}
                  >
                    <Text style={styles.customCollegeText}>Select Other</Text>
                  </TouchableOpacity>
                </View>
              }
            />
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Community-style Selfie Photo Editor Modal */}
      <ImageEditorModal
        visible={showCropModal}
        uri={stagedSelfieUri}
        title="Crop & Attach Selfie"
        subtitle="Crop freely, rotate, or tap ✓ to save selfie"
        confirmLabel="Apply ✓"
        onCancel={() => {
          setShowCropModal(false);
          setStagedSelfieUri(null);
        }}
        onRetake={() => {
          setShowCropModal(false);
          setStagedSelfieUri(null);
          setTimeout(() => handleCaptureSelfie(), 300);
        }}
        onConfirm={(finalUri) => {
          setSelfieUri(finalUri);
          setShowCropModal(false);
          setStagedSelfieUri(null);
        }}
      />
    </SafeAreaView>
  );

  // ── Step 2: Provider Vehicles & KYC Docs ──────────────────────
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <TouchableOpacity onPress={() => setStep(1)} style={{ marginBottom: 16 }}>
            <Text style={{ color: colors.text2, fontSize: 14 }}>← Back</Text>
          </TouchableOpacity>

          <Text style={styles.title}>Vehicle & Documents</Text>
          <Text style={styles.subtitle}>Add your vehicle(s) and documents. You can also add or update them later while offering a ride.</Text>

          <Alert message={error} />

          {/* Verification documents */}
          <Text style={styles.label}>VERIFICATION DOCUMENTS (OPTIONAL)</Text>
          <DocUploadRow label="Driving License" icon="🚘" onUpload={() => showDocPicker('license')}  uri={docs.license}  />
          <DocUploadRow label="College ID Card" icon="🎓" onUpload={() => showDocPicker('collegeId')} uri={docs.collegeId} />

          {/* Multi-vehicle section */}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, marginBottom: 8 }}>
            <Text style={styles.label}>VEHICLE DETAILS ({vehicles.length})</Text>
            <TouchableOpacity onPress={addVehicleRow} style={styles.addVehicleBtn}>
              <Text style={styles.addVehicleText}>+ Add Vehicle</Text>
            </TouchableOpacity>
          </View>

          {vehicles.map((v, i) => (
            <View key={i} style={styles.vehicleCard}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <Text style={{ color: colors.accent, fontSize: 12, fontWeight: '700' }}>🚗 VEHICLE #{i + 1}</Text>
                {vehicles.length > 1 && (
                  <TouchableOpacity onPress={() => removeVehicleRow(i)}>
                    <Text style={{ color: colors.red, fontSize: 12, fontWeight: '600' }}>Remove</Text>
                  </TouchableOpacity>
                )}
              </View>

              <Input
                label="Vehicle Number (e.g. KA01AB1234)"
                icon="🔢"
                value={v.vehicleNumber}
                onChangeText={t => updateVehicleField(i, 'vehicleNumber', t.toUpperCase())}
                placeholder="KA01AB1234"
                autoCapitalize="characters"
              />
              <Input
                label="Vehicle Name (e.g. Jupiter, Swift Dezire)"
                icon="🚗"
                value={v.vehicleName}
                onChangeText={t => updateVehicleField(i, 'vehicleName', t)}
                placeholder="e.g. Jupiter, Swift Dezire, Activa"
                autoCapitalize="words"
              />
            </View>
          ))}

          <Btn
            label={uploading ? 'Uploading…' : 'Complete Registration'}
            onPress={handleSubmitWithDocs}
            loading={loading || uploading}
            style={{ marginTop: 8 }}
          />

          <TouchableOpacity onPress={handleSkipDocs} style={styles.skipBtn} disabled={loading || uploading}>
            <Text style={styles.skipBtnText}>Skip for now & Add while offering ride →</Text>
          </TouchableOpacity>

          <Text style={{ color: colors.text3, fontSize: 11, textAlign: 'center', marginTop: 14 }}>
            Documents are verified by college administrators within 24 hours
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function DocUploadRow({ label, icon, onUpload, uri }) {
  return (
    <TouchableOpacity onPress={onUpload} style={[styles.docRow, uri && styles.docRowDone]} activeOpacity={0.75}>
      <Text style={{ fontSize: 20 }}>{icon}</Text>
      <View style={{ flex: 1 }}>
        <Text style={{ color: '#ffffff', fontSize: 14, fontWeight: '700' }}>{label}</Text>
        <Text style={{ color: uri ? '#2dd4a0' : '#cbd5e1', fontSize: 12, marginTop: 2, fontWeight: '600' }}>
          {uri ? '✓ Uploaded' : 'Tap to upload'}
        </Text>
      </View>
      <Text style={{ fontSize: 18, color: uri ? '#2dd4a0' : '#cbd5e1', fontWeight: '800' }}>{uri ? '✓' : '+'}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: '#07090d' },
  scroll: { flexGrow: 1, padding: spacing.lg, paddingBottom: 48 },
  title:    { color: '#edf0f7',  fontSize: 28, fontWeight: '900', marginBottom: 4 },
  subtitle: { color: '#8b96b0', fontSize: 14, marginBottom: spacing.lg },

  label: {
    color: '#8b96b0',
    fontSize: 10.5,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 6,
  },

  twoColRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 12,
  },

  fieldBlock: {
    marginBottom: 12,
  },

  textInput: {
    backgroundColor: '#161b24',
    borderWidth: 1.5,
    borderColor: '#262d3d',
    borderRadius: radius.lg,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: colors.text,
    fontSize: 14,
  },

  dropdownInput: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dropdownTextPlaceholder: { color: colors.text3, fontSize: 13, flex: 1 },
  dropdownTextActive: { color: colors.text, fontSize: 13, fontWeight: '600', flex: 1 },

  genderGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  genderBox: {
    flex: 1,
    backgroundColor: '#161b24',
    borderWidth: 1.5,
    borderColor: '#262d3d',
    borderRadius: radius.lg,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  genderBoxActive: {
    borderColor: colors.accent,
    backgroundColor: 'rgba(245,166,35,0.08)',
  },
  genderSymbol: { fontSize: 16, color: colors.text2, marginBottom: 4 },
  genderSymbolActive: { color: colors.accent },
  genderLabel: { color: colors.text2, fontSize: 11, fontWeight: '600' },
  genderLabelActive: { color: colors.accent, fontWeight: '800' },

  passInputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#161b24',
    borderWidth: 1.5,
    borderColor: '#262d3d',
    borderRadius: radius.lg,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  passInput: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
  },
  passToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginLeft: 6,
  },
  passToggleBtnText: {
    color: colors.accent,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'flex-end',
  },
  collegeModalBox: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xxl,
    borderTopRightRadius: radius.xxl,
    padding: spacing.lg,
    maxHeight: '80%',
  },
  collegeModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  collegeModalTitle: { color: colors.text, fontSize: 18, fontWeight: '800' },
  collegeSearchInput: {
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 14,
    marginBottom: 12,
  },
  collegeItem: {
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  collegeItemActive: {
    backgroundColor: colors.accentDim,
    borderRadius: radius.md,
    paddingHorizontal: 8,
  },
  collegeItemName: { color: colors.text, fontSize: 14, fontWeight: '700' },
  collegeItemCity: { color: colors.text3, fontSize: 12, marginTop: 2 },
  customCollegeBtn: {
    backgroundColor: colors.accentDim,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: radius.lg,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  customCollegeText: { color: colors.accent, fontSize: 13, fontWeight: '700' },

  docRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#161c2a',
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: '#26344d',
    padding: 14,
    marginBottom: 10,
  },
  docRowDone: { borderColor: 'rgba(45, 212, 160, 0.4)', backgroundColor: 'rgba(45, 212, 160, 0.08)' },
  addVehicleBtn: {
    backgroundColor: colors.accentDim,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  addVehicleText: { color: colors.accent, fontSize: 12, fontWeight: '700' },
  vehicleCard: {
    backgroundColor: colors.surface2,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    marginBottom: 12,
  },
  skipBtn: {
    marginTop: 14,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipBtnText: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '700',
    textDecorationLine: 'underline',
  },
  providerCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1.5,
    borderColor: 'rgba(245,166,35,0.3)',
    padding: 14,
    marginTop: 8,
    marginBottom: 14,
  },
  vChipsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  vChip: {
    width: '48%',
    backgroundColor: '#161b24',
    borderWidth: 1.5,
    borderColor: '#262d3d',
    borderRadius: radius.lg,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 4,
  },
  vChipActive: {
    borderColor: colors.accent,
    backgroundColor: 'rgba(245,166,35,0.12)',
  },
  vChipText: {
    color: colors.text2,
    fontSize: 12,
    fontWeight: '700',
  },
  vChipTextActive: {
    color: colors.accent,
    fontWeight: '800',
  },
  selfieCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.surface2,
    borderRadius: radius.xl,
    borderWidth: 1.5,
    borderColor: 'rgba(245,166,35,0.25)',
    padding: 14,
    marginBottom: spacing.md,
    marginTop: 4,
  },
  selfieAvatarWrap: {
    position: 'relative',
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 2,
    borderColor: colors.accent,
    overflow: 'visible',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1b2230',
  },
  selfieAvatarImage: {
    width: 64,
    height: 64,
    borderRadius: 32,
  },
  selfiePlaceholder: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#161b24',
  },
  selfieCameraBadge: {
    position: 'absolute',
    bottom: -2,
    right: -2,
    backgroundColor: colors.accent,
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#0a0d14',
  },
  selfieTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '800',
    marginBottom: 2,
  },
  selfieSubtitle: {
    color: colors.text3,
    fontSize: 11,
    lineHeight: 15,
    marginBottom: 8,
  },
  selfieBtn: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(245,166,35,0.15)',
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  selfieBtnText: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  selfieCardCaptured: {
    borderColor: 'rgba(34,197,94,0.45)',
    backgroundColor: 'rgba(34,197,94,0.06)',
  },
  selfieCardPending: {
    borderColor: 'rgba(245,166,35,0.4)',
    backgroundColor: 'rgba(245,166,35,0.04)',
  },
  selfieAvatarWrapCaptured: {
    borderColor: colors.green,
  },
  selfieStatusBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.full,
    borderWidth: 1,
  },
  selfieStatusBadgeDone: {
    backgroundColor: 'rgba(34,197,94,0.12)',
    borderColor: 'rgba(34,197,94,0.4)',
  },
  selfieStatusBadgeReq: {
    backgroundColor: 'rgba(245,166,35,0.15)',
    borderColor: 'rgba(245,166,35,0.4)',
  },
  selfieStatusBadgeText: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  selfieBtnCaptured: {
    backgroundColor: 'rgba(34,197,94,0.12)',
    borderColor: 'rgba(34,197,94,0.4)',
  },
});
