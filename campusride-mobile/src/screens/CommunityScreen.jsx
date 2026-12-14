import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, ScrollView, TextInput, TouchableOpacity,
  FlatList, Keyboard, KeyboardAvoidingView, Platform, StyleSheet,
  ActivityIndicator, Alert as RNAlert, Image, Modal, Dimensions, Linking,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import * as DocumentPicker from 'expo-document-picker';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import TopHeader from '../components/TopHeader';
import CropView from '../components/CropView';
import { DarkScope } from '../theme/themed';
import { getCommunityPosts, createCommunityPost, toggleCommunityLike, addCommunityReply, deleteCommunityPost, deleteCommunityReply, getChatMessages, sendChatMessage, deleteChatMessage, reactToChatMessage } from '../services/api';
import { uploadMediaAssetWithRetry } from '../services/cloudinary';
import SignedMediaImage, { openSignedMediaDocument } from '../components/SignedMediaImage';
import { getSharedSocket, resetCommunityUnreadCount, subscribeToTabUnreadCounts, resetTabUnread, syncCollegeChatUnread, resolveCollegeChatLastSeen } from '../hooks/useSocket';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { colors, spacing, radius } from '../theme';
import { Btn, Alert } from '../components/UI';
import { getDisplayUSN } from '../utils/usn';
import SteelDustbin from '../components/SteelDustbin';

const TABS = ['Posts', 'College Chat'];
const POST_TYPES = [
  { value: 'general',   label: '💬 General' },
  { value: 'tip',       label: '💡 Tip' },
  { value: 'question',  label: '❓ Question' },
  { value: 'alert',     label: '🚨 Alert' },
];

export function getCollegeSitcomLounge(collegeName) {
  const norm = (collegeName || '').toLowerCase().trim();
  if (norm.includes('rns') || norm.includes('rnsit')) {
    return { name: 'Central Perk Lounge', tag: '☕ Friends Hangout • RNSIT Community' };
  }
  if (norm.includes('pes') || norm.includes('pesu') || norm.includes('pesit')) {
    return { name: 'The Scranton Branch', tag: '📎 Dunder Mifflin Hub • PES Community' };
  }
  if (norm.includes('bms') || norm.includes('bmsce') || norm.includes('bmsit')) {
    return { name: "MacLaren's Pub Lounge", tag: '🍻 Legendary Hangout • BMS Community' };
  }
  if (norm.includes('rv') || norm.includes('rvce')) {
    return { name: '99th Precinct Hub', tag: '🚨 Brooklyn Nine-Nine • RVCE Community' };
  }
  if (norm.includes('msr') || norm.includes('ramaiah') || norm.includes('msrit')) {
    return { name: 'Big Bang Common Room', tag: '⚛️ Bazinga Lounge • Ramaiah Community' };
  }
  if (norm.includes('dsce') || norm.includes('dayananda') || norm.includes('sagar')) {
    return { name: 'Greendale Study Room', tag: '📚 Study Group • DSCE Community' };
  }
  if (norm.includes('sjbit') || norm.includes('bit') || norm.includes('bangalore institute')) {
    return { name: 'Pawnee Parks Lounge', tag: '🌳 Treat Yo Self • Campus Community' };
  }
  if (norm.includes('jss') || norm.includes('jssate')) {
    return { name: "Monk's Diner", tag: '☕ The Jerry & George Booth • JSS Community' };
  }
  if (norm.includes('new horizon') || norm.includes('nhce')) {
    return { name: 'The Good Place Lounge', tag: '✨ Everything is Fine • NHCE Community' };
  }
  if (norm.includes('oxford')) {
    return { name: 'Dunder Mifflin Annex', tag: '📋 Campus Annex • Oxford Community' };
  }
  
  const sitcomList = [
    { name: 'Central Perk Lounge', tag: `☕ Friends Spot • ${collegeName || 'Campus'} Hub` },
    { name: 'The Scranton Branch', tag: `📎 The Office • ${collegeName || 'Campus'} Hub` },
    { name: "MacLaren's Pub Lounge", tag: `🍻 Legendary Hangout • ${collegeName || 'Campus'} Hub` },
    { name: '99th Precinct Hub', tag: `🚨 Nine-Nine Squad • ${collegeName || 'Campus'} Hub` },
    { name: 'Big Bang Common Room', tag: `⚛️ Bazinga Lounge • ${collegeName || 'Campus'} Hub` },
    { name: 'Greendale Study Room', tag: `📚 Study Group • ${collegeName || 'Campus'} Hub` },
    { name: 'Pawnee Parks Lounge', tag: `🌳 Parks & Rec • ${collegeName || 'Campus'} Hub` },
  ];
  let hash = 0;
  for (let i = 0; i < (collegeName || 'Campus').length; i++) {
    hash = (hash * 31 + (collegeName || 'Campus').charCodeAt(i)) % sitcomList.length;
  }
  return sitcomList[Math.abs(hash)];
}

export function getCategoryBadge(type) {
  switch ((type || '').toLowerCase()) {
    case 'alert':
      return { label: '🚨 CAMPUS ALERT', bg: 'rgba(255, 82, 82, 0.15)', border: '#ff5252', text: '#ff5252' };
    case 'tip':
      return { label: '💡 COMMUTE TIP', bg: 'rgba(0, 168, 150, 0.15)', border: '#007F73', text: '#007F73' };
    case 'question':
      return { label: '❓ QUESTION', bg: 'rgba(0, 229, 255, 0.15)', border: '#00e5ff', text: '#00e5ff' };
    case 'general':
    default:
      return { label: '💬 GENERAL', bg: 'rgba(168, 85, 247, 0.15)', border: '#a855f7', text: '#c084fc' };
  }
}


function formatChatDateHeader(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const msgDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());

  if (msgDate.getTime() === today.getTime()) return 'Today';
  if (msgDate.getTime() === yesterday.getTime()) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatChatTime(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
}

function timeAgo(dateStr) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1)  return 'Just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// ── Posts Tab ─────────────────────────────────────────────────────
function PostsTab({ user }) {
  const { isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const sitcomLounge = getCollegeSitcomLounge(user?.college);
  const scrollRef = useRef(null);
  const postLayoutRef = useRef({});
  const cropRef = useRef(null);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [posts,     setPosts]     = useState([]);

  useEffect(() => {
    const s = Keyboard.addListener('keyboardDidShow', (e) => setKeyboardHeight(e.endCoordinates?.height || 0));
    const h = Keyboard.addListener('keyboardDidHide', () => setKeyboardHeight(0));
    return () => { s.remove(); h.remove(); };
  }, []);

  const scrollToPostReply = (pid) => {
    const layout = postLayoutRef.current[pid];
    if (!layout || !scrollRef.current) return;
    const targetY = Math.max(0, (layout.y + layout.height) - 240);
    setTimeout(() => scrollRef.current?.scrollTo({ y: targetY, animated: true }), 140);
  };
  const [loading,   setLoading]   = useState(true);
  const [content,   setContent]   = useState('');
  const [postType,  setPostType]  = useState('general');
  const [anonymous, setAnonymous] = useState(false);
  const [posting,   setPosting]   = useState(false);
  const [error,     setError]     = useState('');
  const [replyText, setReplyText] = useState({});
  const [showReply, setShowReply] = useState({});
  const [attachment, setAttachment] = useState(null); // { uri, name, type, uploaded, url }
  const [stagedAttachment, setStagedAttachment] = useState(null); // { uri, name, type } - cropped but not yet attached
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [showImageEditorModal, setShowImageEditorModal] = useState(false);
  const [showAttachModal, setShowAttachModal] = useState(false);
  const [previewPhotoUrl, setPreviewPhotoUrl] = useState(null);

  useEffect(() => {
    getCommunityPosts('community')
      .then(data => setPosts((Array.isArray(data) ? data : []).filter(p => p.type !== 'walk')))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const handlePickImage = async () => {
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        RNAlert.alert('Permission Denied', 'Camera roll access is needed to attach images.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        quality: 0.8,
      });
      if (!result.canceled && result.assets && result.assets[0]) {
        const asset = result.assets[0];
        // Cropping an image only crops — stages it locally, does NOT attach until tick mark is clicked
        setStagedAttachment({
          uri: asset.uri,
          originalUri: asset.uri,
          name: asset.fileName || `post_image_${Date.now()}.jpg`,
          type: 'image',
          cropIndex: 0,
        });
        setShowImageEditorModal(true);
      }
    } catch (err) {
      RNAlert.alert('Error', 'Unable to pick image: ' + err.message);
    }
  };

  const handleCameraPhoto = async () => {
    try {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') {
        RNAlert.alert('Permission Denied', 'Camera permission is needed to take photos.');
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        allowsEditing: false,
        quality: 0.8,
      });
      if (!result.canceled && result.assets && result.assets[0]) {
        const asset = result.assets[0];
        // Cropping an image only crops — stages it locally, does NOT attach until tick mark is clicked
        setStagedAttachment({
          uri: asset.uri,
          originalUri: asset.uri,
          name: `camera_${Date.now()}.jpg`,
          type: 'image',
          cropIndex: 0,
        });
        setShowImageEditorModal(true);
      }
    } catch (err) {
      RNAlert.alert('Error', 'Unable to take photo: ' + err.message);
    }
  };

  const handleRecropStagedImage = async () => {
    if (!stagedAttachment?.uri || uploadingAttachment) return;
    try {
      const res = await cropRef.current?.getCropped();
      if (res?.uri) {
        setStagedAttachment(prev => ({
          ...prev,
          uri: res.uri,
        }));
      }
    } catch (err) {
      console.log('[Crop] error:', err);
    }
  };

  const handleRotateStagedImage = async () => {
    if (!stagedAttachment?.uri || uploadingAttachment) return;
    try {
      const manipResult = await ImageManipulator.manipulateAsync(
        stagedAttachment.uri,
        [{ rotate: 90 }],
        { compress: 0.85, format: ImageManipulator.SaveFormat.JPEG }
      );
      if (manipResult && manipResult.uri) {
        setStagedAttachment(prev => ({
          ...prev,
          uri: manipResult.uri,
        }));
      }
    } catch (err) {
      console.log('Rotate error:', err);
    }
  };

  const handleConfirmAndUploadAttachment = async () => {
    if (!stagedAttachment || uploadingAttachment) return;
    setUploadingAttachment(true);
    setError('');
    try {
      let finalUri = stagedAttachment.uri;
      try {
        const res = await cropRef.current?.getCropped();
        if (res?.uri) finalUri = res.uri;
      } catch (cropErr) {
        console.log('[Crop] error:', cropErr);
      }
      const uploadedAsset = await uploadMediaAssetWithRetry(finalUri, { type: 'image', visibility: 'college' });
      if (uploadedAsset?.publicId) {
        setAttachment({
          uri: finalUri,
          name: stagedAttachment.name,
          type: 'image',
          publicId: uploadedAsset.publicId,
          resourceType: uploadedAsset.resourceType || 'image',
          url: uploadedAsset.url || '',
          uploaded: true,
        });
        setStagedAttachment(null);
        setShowImageEditorModal(false);
      } else {
        throw new Error('Upload returned empty media identifier');
      }
    } catch (err) {
      console.log('[Community] Image upload error:', err);
      RNAlert.alert('Upload Failed', 'Could not upload image. Please check your internet connection and try again.');
    } finally {
      setUploadingAttachment(false);
    }
  };

  const handlePost = async () => {
    if (!content.trim() && !attachment && !stagedAttachment) return;
    setPosting(true);
    setError('');
    try {
      let attachments = [];
      let finalAttachment = attachment;

      // If user cropped an image and didn't tap tick mark, attach & upload now
      if (!finalAttachment && stagedAttachment) {
        setUploadingAttachment(true);
        try {
          const uploadedAsset = await uploadMediaAssetWithRetry(stagedAttachment.uri, { type: 'image', visibility: 'college' });
          if (uploadedAsset?.publicId) {
            finalAttachment = {
              uri: stagedAttachment.uri,
              publicId: uploadedAsset.publicId,
              resourceType: uploadedAsset.resourceType || 'image',
              url: uploadedAsset.url || '',
              uploaded: true,
              name: stagedAttachment.name,
            };
            setAttachment(finalAttachment);
            setStagedAttachment(null);
          }
        } catch (uploadErr) {
          setError('Failed to upload image attachment. Check your connection.');
          setPosting(false);
          setUploadingAttachment(false);
          return;
        } finally {
          setUploadingAttachment(false);
        }
      }

      if (finalAttachment) {
        let finalPublicId = finalAttachment.publicId || '';
        let finalResourceType = finalAttachment.resourceType || 'image';
        if (!finalPublicId && finalAttachment.uri) {
          setUploadingAttachment(true);
          try {
            const uploadedAsset = await uploadMediaAssetWithRetry(finalAttachment.uri, { type: 'image', visibility: 'college' });
            finalPublicId = uploadedAsset.publicId || '';
            finalResourceType = uploadedAsset.resourceType || 'image';
          } catch (uploadErr) {
            setError('Failed to upload image attachment. Check your connection.');
            setPosting(false);
            setUploadingAttachment(false);
            return;
          } finally {
            setUploadingAttachment(false);
          }
        }
        if (finalPublicId) {
          attachments.push({
            publicId: finalPublicId,
            resourceType: finalResourceType,
            type: 'image',
            name: finalAttachment.name || 'image.jpg',
          });
        }
      }

      // Backend enum compatibility fallback: map 'general' and 'question' to 'tip'
      const safeType = (postType === 'general' || postType === 'question') ? 'tip' : (postType || 'tip');
      const post = await createCommunityPost({
        content: content.trim() || 'Shared an image',
        type: safeType,
        anonymous,
        attachments,
      });
      setPosts(prev => [{ ...post, displayType: postType }, ...prev]);
      setContent('');
      setAttachment(null);
      setStagedAttachment(null);
    } catch (e) {
      setError(e.message || 'Failed to post');
    } finally {
      setPosting(false);
    }
  };

  const handleLike = async (postId) => {
    // 0ms immediate optimistic UI update
    let prevPosts = null;
    setPosts(prev => {
      prevPosts = prev;
      return prev.map(p => {
        if (p._id !== postId) return p;
        const currentLiked = p.userLiked !== undefined
          ? p.userLiked
          : (Array.isArray(p.likedBy) && p.likedBy.some(id => (id._id || id).toString() === (currentUserId || '').toString()));
        const currentLikes = typeof p.likes === 'number' ? p.likes : (Array.isArray(p.likedBy) ? p.likedBy.length : (Array.isArray(p.likes) ? p.likes.length : 0));
        const nextLiked = !currentLiked;
        const nextLikes = nextLiked ? currentLikes + 1 : Math.max(0, currentLikes - 1);
        return {
          ...p,
          userLiked: nextLiked,
          likes: nextLikes,
        };
      });
    });

    try {
      const updated = await toggleCommunityLike(postId);
      setPosts(prev => prev.map(p => {
        if (p._id !== postId) return p;
        return {
          ...p,
          likes: updated.likes,
          likedBy: updated.likedBy || p.likedBy,
          userLiked: updated.liked,
        };
      }));
    } catch {
      if (prevPosts) setPosts(prevPosts);
    }
  };

  const handleDeleteReply = (postId, replyId) => {
    RNAlert.alert('Delete Comment', 'Are you sure you want to delete this comment?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            setPosts(prev => prev.map(p => {
              if (p._id !== postId) return p;
              return { ...p, replies: (p.replies || []).filter(r => r._id !== replyId) };
            }));
            await deleteCommunityReply(postId, replyId);
          } catch (err) {
            RNAlert.alert('Notice', err.message || 'Failed to delete comment');
          }
        }
      }
    ]);
  };

  const handleReply = async (postId) => {
    const text = replyText[postId]?.trim();
    if (!text) return;

    // 0ms immediate optimistic comment update
    const tempReplyId = 'opt_' + Date.now();
    const optimisticReply = {
      _id: tempReplyId,
      content: text,
      text,
      authorName: user?.name || 'You',
      author: {
        _id: currentUserId,
        name: user?.name || 'You',
        usn: user?.usn,
      },
      createdAt: new Date().toISOString(),
    };

    setReplyText(r => ({ ...r, [postId]: '' }));
    setPosts(prev => prev.map(p => {
      if (p._id !== postId) return p;
      return {
        ...p,
        replies: [...(p.replies || []), optimisticReply],
      };
    }));

    try {
      const updated = await addCommunityReply(postId, text);
      setPosts(prev => prev.map(p => p._id === postId ? updated : p));
    } catch {
      // Revert if request failed
      setPosts(prev => prev.map(p => {
        if (p._id !== postId) return p;
        return {
          ...p,
          replies: (p.replies || []).filter(r => r._id !== tempReplyId),
        };
      }));
      RNAlert.alert('Notice', 'Failed to send comment. Please try again.');
    }
  };

  const handleDelete = (postId) => {
    RNAlert.alert(
      '🗑️ Delete Post',
      'Are you sure you want to delete this community post?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              setPosts(prev => prev.filter(p => p._id !== postId));
              await deleteCommunityPost(postId);
            } catch (err) {
              console.error('Delete post error:', err);
              RNAlert.alert('Notice', err.message || 'Failed to delete post');
            }
          }
        }
      ]
    );
  };

  const currentUserId = user?._id || user?.id || user?.userId;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 88 : 0}
    >
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={{ padding: spacing.md, paddingBottom: keyboardHeight > 0 ? keyboardHeight + 140 : 100 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={true}
      >
        {/* Compose */}
        <View style={[styles.composeCard, { backgroundColor: isDark ? colors.surface : '#ffffff', borderColor: isDark ? colors.border : '#e2e8f0' }]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {POST_TYPES.map(t => (
                <TouchableOpacity
                  key={t.value}
                  onPress={() => setPostType(t.value)}
                  style={[styles.typeChip, postType === t.value && styles.typeChipActive]}
                >
                  <Text style={[styles.typeChipText, postType === t.value && styles.typeChipTextActive]}>{t.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </ScrollView>
          <TextInput
            style={[styles.composeInput, {
              color: isDark ? '#F8FAFC' : '#102A43',
              backgroundColor: isDark ? colors.surface2 : '#F4F7FA',
              borderColor: isDark ? colors.border : '#cbd5e1',
              maxHeight: 160,
            }]}
            value={content}
            onChangeText={setContent}
            placeholder={`Share something with ${sitcomLounge.name}…`}
            placeholderTextColor={isDark ? '#8b96b0' : '#64748b'}
            cursorColor="#007F73"
            selectionColor="rgba(0, 168, 150,0.3)"
            multiline
            scrollEnabled={true}
            maxLength={500}
            onFocus={() => setTimeout(() => scrollRef.current?.scrollTo({ y: 0, animated: true }), 120)}
          />
          {/* Attached Image Preview (After Attachment: Rotate, Crop, and Attach options REMOVED) */}
          {attachment && (
            <View style={[styles.attachmentPreviewRow, { backgroundColor: isDark ? '#162235' : '#f1f5f9', borderColor: colors.green, borderWidth: 1.5 }]}>
              <Image source={{ uri: attachment.uri }} style={styles.attachmentPreviewThumb} />
              <View style={{ flex: 1, paddingHorizontal: 8 }}>
                <Text style={[styles.attachmentPreviewName, { color: isDark ? '#F8FAFC' : '#102A43' }]} numberOfLines={1}>{attachment.name}</Text>
                <Text style={{ color: colors.green, fontSize: 11, fontWeight: '700' }}>
                  ✓ Photo attached
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setAttachment(null)}
                style={styles.attachmentRemoveBtn}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text style={{ color: colors.red, fontSize: 14, fontWeight: '800' }}>✕</Text>
              </TouchableOpacity>
            </View>
          )}

          <View style={styles.composeToolbar}>
            {/* Single Attach button with Photo & Gallery options */}
            <TouchableOpacity
              onPress={() => setShowAttachModal(true)}
              style={styles.attachMainBtn}
              activeOpacity={0.75}
            >
              <Text style={styles.attachMainIcon}>📎</Text>
              <Text style={styles.attachMainText}>Attach</Text>
            </TouchableOpacity>

            <TouchableOpacity onPress={() => setAnonymous(a => !a)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <View style={[styles.checkbox, anonymous && styles.checkboxActive]}>
                {anonymous && <Text style={{ color: '#000', fontSize: 10, fontWeight: '800' }}>✓</Text>}
              </View>
              <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 12 }}>Anonymous</Text>
            </TouchableOpacity>

            <Btn
              label={posting ? 'Posting…' : 'Post'}
              onPress={handlePost}
              loading={posting || uploadingAttachment}
              style={{ paddingHorizontal: 16, paddingVertical: 8 }}
            />
          </View>
          <Alert message={error} />
        </View>

      {/* Attach Modal with Take Photo or Upload options */}
      <Modal
        visible={showAttachModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowAttachModal(false)}
      >
        <TouchableOpacity
          style={styles.modalBackdrop}
          activeOpacity={1}
          onPress={() => setShowAttachModal(false)}
        >
          <View style={styles.attachModalCard}>
            <Text style={styles.attachModalTitle}>📎 Attach Media</Text>
            <Text style={styles.attachModalSub}>Choose an option to add to your campus post</Text>

            <TouchableOpacity
              style={styles.attachModalOption}
              onPress={() => {
                setShowAttachModal(false);
                setTimeout(handleCameraPhoto, 200);
              }}
              activeOpacity={0.8}
            >
              <View style={[styles.attachIconWrap, { backgroundColor: 'rgba(0, 229, 255, 0.15)' }]}>
                <Text style={{ fontSize: 20 }}>📷</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.attachOptionTitle}>Take Photo</Text>
                <Text style={styles.attachOptionSub}>Capture directly with your camera</Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.attachModalOption}
              onPress={() => {
                setShowAttachModal(false);
                setTimeout(handlePickImage, 200);
              }}
              activeOpacity={0.8}
            >
              <View style={[styles.attachIconWrap, { backgroundColor: 'rgba(0, 168, 150, 0.15)' }]}>
                <Text style={{ fontSize: 20 }}>🖼️</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.attachOptionTitle}>Choose from Gallery</Text>
                <Text style={styles.attachOptionSub}>Select and crop photo from library</Text>
              </View>
            </TouchableOpacity>

            
          </View>
        </TouchableOpacity>
      </Modal>

      {/* ── Full-Screen Photo Editor & Cropper Modal ── */}
      <Modal
        visible={showImageEditorModal && Boolean(stagedAttachment)}
        transparent={false}
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {
          if (!uploadingAttachment) {
            setShowImageEditorModal(false);
            setStagedAttachment(null);
          }
        }}
      >
        <SafeAreaView edges={['top', 'bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: isDark ? '#000000' : '#F4F7FA' }}>
          {/* Clean Top Bar: Back Arrow & Title */}
          <View style={{
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: 16,
            paddingVertical: 14,
            borderBottomWidth: 1,
            borderBottomColor: isDark ? '#1c2638' : '#e2e8f0',
            backgroundColor: isDark ? '#0a0e17' : '#ffffff',
          }}>
            <TouchableOpacity
              onPress={() => {
                if (!uploadingAttachment) {
                  setShowImageEditorModal(false);
                  setStagedAttachment(null);
                  setTimeout(() => {
                    handlePickImage();
                  }, 350);
                }
              }}
              style={{ padding: 6, marginRight: 12 }}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 24, fontWeight: '700' }}>←</Text>
            </TouchableOpacity>
            <View>
              <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 16, fontWeight: '800' }}>Crop & Attach Photo</Text>
              <Text style={{ color: isDark ? '#8b96b0' : '#475569', fontSize: 11 }}>Crop freely, rotate, or tap ✓ to attach</Text>
            </View>
          </View>

          {/* Interactive crop editor: drag the box / corners, pick a ratio */}
          <View style={{ flex: 1, backgroundColor: isDark ? '#000000' : '#102A43' }}>
            <CropView ref={cropRef} uri={stagedAttachment?.uri} accent={colors.accent} />
          </View>

          {/* Bottom Floating Bar with Rotate and Attach ✓ */}
          <View style={{
            paddingHorizontal: 16,
            paddingTop: 14,
            paddingBottom: Math.max(insets.bottom, 16),
            backgroundColor: isDark ? '#0a0e17' : '#ffffff',
            borderTopWidth: 1,
            borderTopColor: isDark ? '#1c2638' : '#e2e8f0',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}>
            {/* 1. Rotate */}
            <TouchableOpacity
              onPress={handleRotateStagedImage}
              disabled={uploadingAttachment}
              style={{
                flex: 1,
                minHeight: 46,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                backgroundColor: isDark ? '#1e293b' : '#fffbeb',
                borderWidth: 1.5,
                borderColor: colors.accent,
                borderRadius: radius.md,
                paddingVertical: 12,
                paddingHorizontal: 8,
              }}
              activeOpacity={0.75}
            >
              <Text style={{ fontSize: 16, color: colors.accent }}>🔄</Text>
              <Text style={{ color: isDark ? colors.accent : '#b45309', fontSize: 14, fontWeight: '800' }} numberOfLines={1}>Rotate</Text>
            </TouchableOpacity>

            {/* 2. Attach (✓) */}
            <TouchableOpacity
              onPress={handleConfirmAndUploadAttachment}
              disabled={uploadingAttachment}
              style={{
                flex: 1.3,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                backgroundColor: '#007F73',
                borderRadius: radius.md,
                paddingVertical: 12,
                paddingHorizontal: 8,
              }}
              activeOpacity={0.8}
            >
              {uploadingAttachment ? (
                <ActivityIndicator size="small" color="#000" />
              ) : (
                <>
                  <Text style={{ color: '#000', fontSize: 16, fontWeight: '900' }}>✓</Text>
                  <Text style={{ color: '#000', fontSize: 14, fontWeight: '900' }} numberOfLines={1}>Attach Photo</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </Modal>

      {/* Full-Screen Image Viewer Modal for Post Photos */}
      <Modal
        visible={Boolean(previewPhotoUrl)}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setPreviewPhotoUrl(null)}
      >
        <SafeAreaView edges={['top', 'bottom']} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.96)', justifyContent: 'center', alignItems: 'center' }}>
          <TouchableOpacity
            style={{
              position: 'absolute',
              top: 40,
              right: 20,
              zIndex: 999,
              width: 44,
              height: 44,
              borderRadius: 22,
              backgroundColor: 'rgba(255,255,255,0.2)',
              justifyContent: 'center',
              alignItems: 'center',
            }}
            onPress={() => setPreviewPhotoUrl(null)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Text style={{ color: '#ffffff', fontSize: 22, fontWeight: '900' }}>✕</Text>
          </TouchableOpacity>
          {previewPhotoUrl ? (
            <SignedMediaImage
              media={previewPhotoUrl}
              fallbackType="image"
              style={{ width: '96%', height: '82%' }}
              resizeMode="contain"
              placeholderBg="#000000"
            />
          ) : null}
        </SafeAreaView>
      </Modal>

      {/* Posts */}
      {loading ? (
        <ActivityIndicator color={colors.accent} style={{ marginTop: 32 }} />
      ) : posts.map(post => {
        const isOwner = Boolean(
          (post.author?._id && String(post.author._id) === String(currentUserId)) ||
          (post.author && String(post.author) === String(currentUserId)) ||
          (post.authorId && String(post.authorId) === String(currentUserId)) ||
          user?.role === 'admin'
        );
        const badge = getCategoryBadge(post.displayType || post.type);

        return (
          <View
            key={post._id}
            onLayout={(e) => {
              postLayoutRef.current[post._id] = e.nativeEvent.layout;
            }}
            style={[styles.postCard, { backgroundColor: isDark ? colors.surface : '#ffffff', borderColor: isDark ? colors.border : '#e2e8f0' }]}
          >
            {/* Top Category Badge Displayed Prominently Above Post Content */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', flex: 1 }}>
                <View style={[styles.postCategoryBadge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                  <Text style={[styles.postCategoryBadgeText, { color: badge.text }]}>
                    {badge.label}
                  </Text>
                </View>
                {(post.college === '__all__' || post.isAllColleges) && (
                  <View style={[styles.postCategoryBadge, { backgroundColor: 'rgba(39,199,181,0.16)', borderColor: 'rgba(39,199,181,0.45)' }]}>
                    <Text style={[styles.postCategoryBadgeText, { color: '#27C7B5' }]}>
                      🌐 All Colleges Announcement
                    </Text>
                  </View>
                )}
              </View>
              {isOwner && (
                <TouchableOpacity
                  onPress={() => handleDelete(post._id)}
                  style={[styles.deleteBadgeBtn, { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 }]}
                  activeOpacity={0.7}
                  accessibilityLabel="Delete post"
                >
                  <SteelDustbin size={14} />
                </TouchableOpacity>
              )}
            </View>

            <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 14.5, lineHeight: 21, marginBottom: 10 }}>{post.content}</Text>
            
            {Array.isArray(post.attachments) && post.attachments.map((att, attIdx) => (att?.publicId || att?.url) ? (
              <TouchableOpacity
                key={attIdx}
                activeOpacity={0.9}
                onPress={() => setPreviewPhotoUrl(att)}
                style={{ marginBottom: 10, borderRadius: radius.md, overflow: 'hidden', backgroundColor: '#0a0e17' }}
              >
                <SignedMediaImage
                  media={att}
                  fallbackType={att?.type === 'pdf' ? 'raw' : 'image'}
                  style={{ width: '100%', height: 240, borderRadius: radius.md }}
                  resizeMode="contain"
                  placeholderBg="#0a0e17"
                />
                <View style={{
                  position: 'absolute',
                  bottom: 8,
                  right: 8,
                  backgroundColor: 'rgba(0,0,0,0.7)',
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: radius.sm,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 4,
                }}>
                  <Text style={{ color: '#ffffff', fontSize: 11, fontWeight: '700' }}>🔍 Tap to expand</Text>
                </View>
              </TouchableOpacity>
            ) : null)}

            <View style={styles.postFooterRow}>
              <Text style={{ color: isDark ? colors.text3 : '#64748b', fontSize: 11 }}>
                {post.anonymous ? '🎭 Anonymous' : `👤 ${post.author?.name || post.authorName || 'Campus Commuter'}`} · {timeAgo(post.createdAt)}
              </Text>
              
              <View style={{ flexDirection: 'row', gap: 16 }}>
                {(() => {
                  const likeCount = typeof post.likes === 'number' ? post.likes : (Array.isArray(post.likedBy) ? post.likedBy.length : (Array.isArray(post.likes) ? post.likes.length : 0));
                  const isLiked = post.userLiked !== undefined
                    ? post.userLiked
                    : (Array.isArray(post.likedBy) && post.likedBy.some(id => (id._id || id).toString() === (currentUserId || '').toString()));
                  return (
                    <TouchableOpacity onPress={() => handleLike(post._id)} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <Text style={{ fontSize: 14 }}>{isLiked ? '❤️' : '🤍'}</Text>
                      <Text style={[{ color: isLiked ? colors.accent : (isDark ? colors.text2 : '#475569'), fontSize: 12, fontWeight: isLiked ? '700' : '500' }]}>
                        {likeCount}
                      </Text>
                    </TouchableOpacity>
                  );
                })()}
                <TouchableOpacity onPress={() => setShowReply(s => ({ ...s, [post._id]: !s[post._id] }))} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <Text style={{ fontSize: 14 }}>💬</Text>
                  <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 12 }}>{post.replies?.length || 0}</Text>
                </TouchableOpacity>
              </View>
            </View>

            {showReply[post._id] && (
              <View style={{ marginTop: 10, flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <TextInput
                  style={[styles.replyInput, {
                    flex: 1,
                    maxHeight: 110,
                    minHeight: 44,
                    color: isDark ? '#F8FAFC' : '#102A43',
                    backgroundColor: isDark ? '#162235' : '#f1f5f9',
                    borderColor: isDark ? '#26344d' : '#cbd5e1',
                    fontSize: 14,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                  }]}
                  value={replyText[post._id] || ''}
                  onChangeText={t => {
                    setReplyText(r => ({ ...r, [post._id]: t }));
                  }}
                  placeholder="Write a reply…"
                  placeholderTextColor={isDark ? '#8b96b0' : '#64748b'}
                  cursorColor="#007F73"
                  selectionColor="rgba(0, 168, 150,0.3)"
                  multiline={true}
                  scrollEnabled={true}
                  onFocus={() => scrollToPostReply(post._id)}
                  onContentSizeChange={() => scrollToPostReply(post._id)}
                />
                <TouchableOpacity onPress={() => handleReply(post._id)} style={styles.replyBtn}>
                  <Text style={{ color: '#000', fontWeight: '700', fontSize: 12 }}>Send</Text>
                </TouchableOpacity>
              </View>
            )}
            {(post.replies || []).map((r, i) => {
              const replyAuthorId = (r.authorId?._id || r.authorId || '').toString();
              const postAuthorId = (post.author?._id || post.author || '').toString();
              const myIdStr = (currentUserId || '').toString();
              const canDeleteReply = replyAuthorId === myIdStr || postAuthorId === myIdStr || user?.role === 'admin';

              return (
                <View key={r._id || i} style={[styles.reply, { backgroundColor: isDark ? colors.surface2 : '#F4F7FA', borderColor: isDark ? colors.border : '#e2e8f0', borderWidth: 1 }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '700' }}>
                      {r.authorName || 'User'}
                    </Text>
                    {canDeleteReply && (
                      <TouchableOpacity
                        onPress={() => handleDeleteReply(post._id, r._id)}
                        style={{ alignItems: 'center', justifyContent: 'center', padding: 4 }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        accessibilityLabel="Delete reply"
                      >
                        <SteelDustbin size={12} />
                      </TouchableOpacity>
                    )}
                  </View>
                  <Text style={{ color: isDark ? colors.text : '#1e293b', fontSize: 13, marginTop: 3 }}>{r.content}</Text>
                </View>
              );
            })}
          </View>
        );
      })}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const QUICK_REACTION_EMOJIS = ['👍', '❤️', '😆', '😮', '😢', '🙏'];
const EXTENDED_REACTION_EMOJIS = [
  '😂', '🔥', '👏', '💯', '🙌', '🥳', '🤩', '😎',
  '🤔', '👀', '💜', '💚', '🎉', '🚀', '✨', '🚗',
  '🎓', '☕', '🤝', '🫡', '🥹', '🤯', '⚡', '✅',
];

// ── College Chat Tab ──────────────────────────────────────────────
function CollegeChatTab({ user }) {
  const sitcomLounge = getCollegeSitcomLounge(user?.college);
  const [messages, setMessages] = useState([]);
  const [input,    setInput]    = useState('');
  const [chatFile, setChatFile] = useState(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [loading,  setLoading]  = useState(true);
  const [anonymous,setAnonymous]= useState(false);
  const [reactionTargetMsg, setReactionTargetMsg] = useState(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [androidPadding, setAndroidPadding] = useState(0);
  const socketRef  = useRef(null);
  const flatRef    = useRef(null);
  const insets     = useSafeAreaInsets();
  const { isDark } = useTheme();

  useEffect(() => {
    const handleShow = (e) => {
      setKeyboardVisible(true);
      const kh = e.endCoordinates?.height || 0;
      setKeyboardHeight(kh);
      if (Platform.OS === 'android') {
        setAndroidPadding(kh);
      }
      setTimeout(() => flatRef.current?.scrollToEnd({ animated: true }), 100);
    };

    const handleHide = () => {
      setKeyboardVisible(false);
      setKeyboardHeight(0);
      setAndroidPadding(0);
    };

    const showSub1 = Keyboard.addListener('keyboardDidShow', handleShow);
    const hideSub1 = Keyboard.addListener('keyboardDidHide', handleHide);
    const showSub2 = Platform.OS === 'ios' ? Keyboard.addListener('keyboardWillShow', handleShow) : null;
    const hideSub2 = Platform.OS === 'ios' ? Keyboard.addListener('keyboardWillHide', handleHide) : null;

    return () => {
      showSub1.remove();
      hideSub1.remove();
      showSub2?.remove();
      hideSub2?.remove();
    };
  }, []);

  useEffect(() => {
    if (!user?.college) return;
    setLoading(true);
    getChatMessages(user.college)
      .then(data => setMessages(Array.isArray(data) ? data : []))
      .catch(() => {})
      .finally(() => setLoading(false));

    const uid = user._id || user.userId;
    const socket = getSharedSocket(uid, user.role);
    socketRef.current = socket;
    if (!socket) return;

    const joinRoom = () => {
      socket.emit('join-college-chat');
    };
    const onAuthenticated = (res) => {
      if (res?.success) joinRoom();
    };
    const onReceive = (msg) => {
      if (!msg) return;
      setMessages(prev => {
        if (msg._id && prev.some(m => String(m._id) === String(msg._id))) return prev;
        return [...prev, msg];
      });
      setTimeout(() => flatRef.current?.scrollToEnd({ animated: true }), 100);
    };
    const onDeleted = ({ messageId }) => {
      setMessages(prev => prev.filter(m => String(m._id) !== String(messageId)));
    };
    const onReaction = ({ messageId, reactions }) => {
      if (!messageId) return;
      setMessages(prev => prev.map(m => {
        if (String(m._id) !== String(messageId)) return m;
        const normalized = (Array.isArray(reactions) ? reactions : []).map(r => ({
          ...r,
          reactedByMe: Array.isArray(r.userIds) ? r.userIds.includes(String(uid)) : Boolean(r.reactedByMe),
        }));
        return { ...m, reactions: normalized };
      }));
    };

    if (socket.connected) {
      joinRoom();
    }
    socket.on('connect', joinRoom);
    socket.on('authenticated', onAuthenticated);
    socket.on('receive-community-message', onReceive);
    socket.on('community-message-deleted', onDeleted);
    socket.on('community-message-reaction', onReaction);

    return () => {
      socket.off('connect', joinRoom);
      socket.off('authenticated', onAuthenticated);
      socket.off('receive-community-message', onReceive);
      socket.off('community-message-deleted', onDeleted);
      socket.off('community-message-reaction', onReaction);
    };
  }, [user?.college, user?._id, user?.userId, user?.role]);

  const pickChatDocument = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: [
          'application/pdf',
          'application/msword',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'text/plain',
          'application/vnd.ms-excel',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        ],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) return;
      const file = result.assets[0];

      // Block images and videos explicitly
      const isImageOrVideo = (file.mimeType && (file.mimeType.startsWith('image/') || file.mimeType.startsWith('video/'))) ||
        /\.(jpe?g|png|gif|webp|bmp|svg|mp4|mov|avi|mkv|wmv|3gp)$/i.test(file.name || '');

      if (isImageOrVideo) {
        RNAlert.alert('Only Documents Allowed', 'Only files and PDFs can be attached in college chat. Images and videos are not allowed.');
        return;
      }

      setChatFile({
        uri: file.uri,
        name: file.name || 'document.pdf',
        size: file.size || 0,
        mimeType: file.mimeType || 'application/pdf',
      });
    } catch (err) {
      RNAlert.alert('Error', err.message || 'Could not select document');
    }
  };

  const sendMsg = async () => {
    const cleanText = input.trim();
    if ((!cleanText && !chatFile) || uploadingFile) return;

    let fileAttachment = null;
    if (chatFile) {
      try {
        setUploadingFile(true);
        const uploadedAsset = await uploadMediaAssetWithRetry(chatFile.uri, { type: 'pdf', visibility: 'college' });
        fileAttachment = {
          publicId: uploadedAsset.publicId,
          resourceType: uploadedAsset.resourceType || 'raw',
          name: chatFile.name,
          size: chatFile.size,
          fileType: 'pdf',
        };
      } catch (err) {
        RNAlert.alert('Upload Failed', 'Failed to upload document. Please try again.');
        setUploadingFile(false);
        return;
      } finally {
        setUploadingFile(false);
      }
    }

    try {
      setUploadingFile(true);
      const sent = await sendChatMessage(cleanText, anonymous, fileAttachment);
      if (sent?._id) {
        setMessages(prev => {
          if (prev.some(m => String(m._id) === String(sent._id))) return prev;
          return [...prev, sent];
        });
        setTimeout(() => flatRef.current?.scrollToEnd({ animated: true }), 100);
      }
      setInput('');
      setChatFile(null);
    } catch (err) {
      RNAlert.alert('Message Not Sent', err?.message || 'Could not send message. Please check your connection and try again.');
    } finally {
      setUploadingFile(false);
    }
  };

  const deleteMsg = async (messageId) => {
    try {
      await deleteChatMessage(messageId);
      setMessages(prev => prev.filter(m => String(m._id) !== String(messageId)));
    } catch (err) {
      RNAlert.alert('Delete Failed', err?.message || 'Could not delete message.');
    }
  };

  const handleReact = async (messageId, emoji) => {
    if (!messageId || !emoji) return;
    setReactionTargetMsg(null);
    setShowEmojiPicker(false);
    // Optimistic reaction toggle
    setMessages(prev => prev.map(m => {
      if (String(m._id) !== String(messageId)) return m;
      const list = Array.isArray(m.reactions) ? [...m.reactions] : [];
      const idx = list.findIndex(r => r.emoji === emoji);
      if (idx >= 0) {
        const cur = list[idx];
        if (cur.reactedByMe) {
          const nextCnt = Math.max(0, (cur.count || 1) - 1);
          if (nextCnt === 0) list.splice(idx, 1);
          else list[idx] = { ...cur, count: nextCnt, reactedByMe: false };
        } else {
          list[idx] = { ...cur, count: (cur.count || 0) + 1, reactedByMe: true };
        }
      } else {
        list.push({ emoji, count: 1, reactedByMe: true });
      }
      return { ...m, reactions: list };
    }));
    try {
      const res = await reactToChatMessage(messageId, emoji);
      if (Array.isArray(res?.reactions)) {
        setMessages(prev => prev.map(m => (
          String(m._id) === String(messageId) ? { ...m, reactions: res.reactions } : m
        )));
      }
    } catch {}
  };

  const myId = user?._id || user?.userId;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
      <View style={{ flex: 1 }}>
        {loading ? (
          <ActivityIndicator color={colors.accent} style={{ flex: 1, marginTop: 40 }} />
        ) : (
          <FlatList
            ref={flatRef}
            data={messages}
            style={{ flex: 1 }}
            keyExtractor={(item, i) => item._id || String(i)}
            contentContainerStyle={{ padding: spacing.md, paddingBottom: 16 }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={true}
            onContentSizeChange={() => flatRef.current?.scrollToEnd({ animated: false })}
            renderItem={({ item, index }) => {
              const isMe = item.senderId === myId;
              const timeStr = formatChatTime(item.createdAt);
              const currentDateHeader = formatChatDateHeader(item.createdAt);
              const prevMsg = index > 0 ? messages[index - 1] : null;
              const prevDateHeader = prevMsg ? formatChatDateHeader(prevMsg.createdAt) : null;
              const showDateHeader = !prevMsg || (currentDateHeader && currentDateHeader !== prevDateHeader);

              return (
                <View>
                  {showDateHeader && (
                    <View style={{ alignItems: 'center', marginVertical: 12 }}>
                      <View style={{
                        backgroundColor: isDark ? 'rgba(30, 41, 59, 0.85)' : '#e2e8f0',
                        paddingHorizontal: 12,
                        paddingVertical: 4,
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: isDark ? '#334155' : '#cbd5e1',
                      }}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: isDark ? '#94a3b8' : '#475569' }}>
                          {currentDateHeader}
                        </Text>
                      </View>
                    </View>
                  )}
                  <View style={[styles.msgRow, isMe && styles.msgRowMe]}>
                  <View style={{ maxWidth: '84%', alignItems: isMe ? 'flex-end' : 'flex-start' }}>
                  <View style={{ flexDirection: isMe ? 'row-reverse' : 'row', alignItems: 'flex-end', gap: 6 }}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onLongPress={() => {
                      setShowEmojiPicker(false);
                      setReactionTargetMsg(item);
                    }}
                    delayLongPress={220}
                    style={[
                      styles.msgBubble,
                      { maxWidth: '92%' },
                      isMe ? styles.msgBubbleMe : { backgroundColor: isDark ? colors.surface2 : '#f1f5f9', borderColor: isDark ? colors.border : '#e2e8f0', borderWidth: 1 }
                    ]}
                  >
                    {(item.college === '__all__' || item.isAllColleges) && (
                      <Text style={{ color: '#27C7B5', fontSize: 10, fontWeight: '800', marginBottom: 3 }}>
                        🌐 Official Campus Broadcast (All Colleges)
                      </Text>
                    )}
                    {!isMe && (
                      <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '700', marginBottom: 2 }}>
                        {item.anonymous ? '🎭 Anonymous' : item.senderName}
                        {item.senderUsn ? ` · ${getDisplayUSN(item.senderUsn, 'Buddy')}` : ''}
                      </Text>
                    )}
                    {(item.fileAttachment?.publicId || item.fileAttachment?.url) && (
                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => {
                          openSignedMediaDocument(item.fileAttachment, item.fileAttachment?.fileType || 'raw').catch(() => {
                            RNAlert.alert('Unable to open', 'Could not open document link.');
                          });
                        }}
                        style={[
                          styles.chatDocCard,
                          {
                            backgroundColor: isMe ? 'rgba(0,0,0,0.1)' : (isDark ? '#142536' : '#FFFFFF'),
                            borderColor: isMe ? 'rgba(0,0,0,0.15)' : (isDark ? '#334155' : '#cbd5e1')
                          }
                        ]}
                      >
                        <Text style={{ fontSize: 22, marginRight: 8 }}>📄</Text>
                        <View style={{ flex: 1, marginRight: 6 }}>
                          <Text style={[styles.chatDocName, isMe ? { color: '#000000' } : { color: isDark ? '#F8FAFC' : '#102A43' }]} numberOfLines={1}>
                            {item.fileAttachment.name || 'Document.pdf'}
                          </Text>
                          <Text style={[styles.chatDocMeta, isMe ? { color: 'rgba(0,0,0,0.6)' } : { color: isDark ? '#94a3b8' : '#64748b' }]}>
                            {item.fileAttachment.size ? `${(item.fileAttachment.size / 1024).toFixed(0)} KB · ` : ''}Tap to open
                          </Text>
                        </View>
                        <Text style={{ fontSize: 15 }}>⬇️</Text>
                      </TouchableOpacity>
                    )}
                    {item.message ? (
                      <Text style={[styles.msgText, isMe ? styles.msgTextMe : { color: isDark ? '#F8FAFC' : '#102A43' }]}>{item.message}</Text>
                    ) : null}
                    {timeStr ? (
                      <Text style={{
                        fontSize: 9.5,
                        marginTop: 4,
                        alignSelf: 'flex-end',
                        color: isMe ? 'rgba(0,0,0,0.6)' : (isDark ? '#8b96b0' : '#64748b'),
                        fontWeight: '500'
                      }}>
                        {timeStr}
                      </Text>
                    ) : null}
                  </TouchableOpacity>
                  </View>

                  {Array.isArray(item.reactions) && item.reactions.length > 0 && (
                    <View style={{
                      flexDirection: 'row',
                      flexWrap: 'wrap',
                      gap: 5,
                      marginTop: 4,
                      justifyContent: isMe ? 'flex-end' : 'flex-start',
                    }}>
                      {item.reactions.map((r) => (
                        <TouchableOpacity
                          key={r.emoji}
                          onPress={() => handleReact(item._id, r.emoji)}
                          activeOpacity={0.75}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            paddingHorizontal: 8,
                            paddingVertical: 3,
                            borderRadius: 99,
                            backgroundColor: r.reactedByMe
                              ? 'rgba(39,199,181,0.18)'
                              : (isDark ? '#142536' : '#ffffff'),
                            borderWidth: 1,
                            borderColor: r.reactedByMe
                              ? '#27C7B5'
                              : (isDark ? '#223A54' : '#cbd5e1'),
                          }}
                        >
                          <Text style={{ fontSize: 13 }}>{r.emoji}</Text>
                          <Text style={{
                            fontSize: 11,
                            fontWeight: '700',
                            color: r.reactedByMe ? '#27C7B5' : (isDark ? '#cbd5e1' : '#334155'),
                          }}>
                            {r.count}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                  </View>
                </View>
                </View>
              );
            }}
          />
        )}
        {chatFile && (
          <View style={[
            styles.chatFilePreviewRow,
            {
              backgroundColor: isDark ? '#162235' : '#f1f5f9',
              borderTopColor: isDark ? '#26344d' : '#e2e8f0',
            }
          ]}>
            <Text style={{ fontSize: 18, marginRight: 8 }}>📄</Text>
            <View style={{ flex: 1 }}>
              <Text style={[styles.chatFileName, { color: isDark ? '#F8FAFC' : '#102A43' }]} numberOfLines={1}>
                {chatFile.name}
              </Text>
              <Text style={{ color: isDark ? '#8b96b0' : '#64748b', fontSize: 10 }}>
                {chatFile.size ? `${(chatFile.size / 1024).toFixed(0)} KB · Ready to send` : 'Ready to send'}
              </Text>
            </View>
            <TouchableOpacity onPress={() => setChatFile(null)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Text style={{ color: colors.red, fontSize: 16, fontWeight: '800', paddingHorizontal: 6 }}>✕</Text>
            </TouchableOpacity>
          </View>
        )}
        <View style={[
          styles.chatInput,
          {
            backgroundColor: isDark ? '#0c121e' : '#ffffff',
            borderTopColor: isDark ? '#1c2638' : '#e2e8f0',
            marginBottom: Platform.OS === 'android' ? (keyboardHeight > 0 ? keyboardHeight + 24 : 0) : 0,
            paddingBottom: (keyboardVisible || androidPadding > 0) ? 10 : Math.max(insets.bottom, 10),
          }
        ]}>
          <TouchableOpacity
            onPress={() => setAnonymous(a => !a)}
            style={{
              padding: 8,
              justifyContent: 'center',
              alignItems: 'center',
              borderRadius: radius.md,
              backgroundColor: anonymous ? 'rgba(0, 168, 150, 0.16)' : 'transparent',
            }}
            activeOpacity={0.7}
            accessibilityLabel={anonymous ? 'Anonymous mode active' : 'Named mode active'}
          >
            <Text style={{ fontSize: 20 }}>{anonymous ? '🎭' : '👤'}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={pickChatDocument}
            style={{ padding: 8, justifyContent: 'center', alignItems: 'center' }}
            activeOpacity={0.7}
            disabled={uploadingFile}
          >
            <Text style={{ fontSize: 20 }}>📎</Text>
          </TouchableOpacity>
          <TextInput
            style={[
              styles.chatTextInput,
              {
                color: isDark ? '#F8FAFC' : '#102A43',
                backgroundColor: isDark ? '#162235' : '#f1f5f9',
                borderColor: isDark ? '#26344d' : '#cbd5e1',
              }
            ]}
            value={input}
            onChangeText={(t) => {
              setInput(t);
              flatRef.current?.scrollToEnd({ animated: true });
            }}
            onFocus={() => {
              setTimeout(() => flatRef.current?.scrollToEnd({ animated: true }), 150);
            }}
            placeholder={anonymous ? 'Send anonymously…' : `Message ${sitcomLounge.name}…`}
            placeholderTextColor={isDark ? '#8b96b0' : '#64748b'}
            cursorColor="#007F73"
            selectionColor="rgba(0, 168, 150,0.3)"
            multiline={true}
            scrollEnabled={true}
            textAlignVertical="center"
            returnKeyType="default"
          />
          <TouchableOpacity
            style={[styles.sendBtn, uploadingFile && { opacity: 0.7 }]}
            onPress={sendMsg}
            activeOpacity={0.8}
            disabled={uploadingFile}
          >
            {uploadingFile ? (
              <ActivityIndicator color="#000" size="small" />
            ) : (
              <Text style={{ color: '#000', fontSize: 16, fontWeight: '800' }}>➤</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>

      {/* Floating Message Reaction Bar & Extended Emoji Picker */}
      <Modal
        visible={Boolean(reactionTargetMsg)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setReactionTargetMsg(null);
          setShowEmojiPicker(false);
        }}
      >
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => {
            setReactionTargetMsg(null);
            setShowEmojiPicker(false);
          }}
          style={{
            flex: 1,
            backgroundColor: 'rgba(2, 6, 23, 0.58)',
            justifyContent: 'center',
            alignItems: 'center',
            paddingHorizontal: 20,
          }}
        >
          <TouchableOpacity
            activeOpacity={1}
            onPress={() => {}}
            style={{ width: '100%', maxWidth: 360, alignItems: 'center' }}
          >
            {/* Message Preview Card */}
            {reactionTargetMsg && (
              <View style={{
                width: '100%',
                backgroundColor: isDark ? '#142536' : '#ffffff',
                borderRadius: 14,
                paddingHorizontal: 14,
                paddingVertical: 10,
                marginBottom: 12,
                borderWidth: 1,
                borderColor: isDark ? '#223A54' : '#cbd5e1',
              }}>
                <Text style={{ fontSize: 11, fontWeight: '700', color: colors.accent, marginBottom: 2 }}>
                  {reactionTargetMsg.anonymous ? '🎭 Anonymous' : (reactionTargetMsg.senderName || 'Student')}
                </Text>
                <Text numberOfLines={2} style={{ fontSize: 13.5, color: isDark ? '#F8FAFC' : '#102A43' }}>
                  {reactionTargetMsg.message || (reactionTargetMsg.fileAttachment?.name ? `📄 ${reactionTargetMsg.fileAttachment.name}` : 'Message')}
                </Text>
              </View>
            )}

            {/* Quick Reaction Pill Bar */}
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              backgroundColor: isDark ? '#1e293b' : '#ffffff',
              borderRadius: 28,
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderWidth: 1,
              borderColor: isDark ? '#334155' : '#e2e8f0',
              shadowColor: '#000',
              shadowOpacity: 0.22,
              shadowRadius: 10,
              elevation: 8,
              gap: 4,
            }}>
              {QUICK_REACTION_EMOJIS.map((em) => {
                const alreadyReacted = Array.isArray(reactionTargetMsg?.reactions) &&
                  reactionTargetMsg.reactions.some(r => r.emoji === em && r.reactedByMe);
                return (
                  <TouchableOpacity
                    key={em}
                    onPress={() => handleReact(reactionTargetMsg?._id, em)}
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 19,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: alreadyReacted ? 'rgba(39,199,181,0.22)' : 'transparent',
                    }}
                  >
                    <Text style={{ fontSize: 22 }}>{em}</Text>
                  </TouchableOpacity>
                );
              })}

              {/* Extended Emoji Picker Toggle (+) */}
              <TouchableOpacity
                onPress={() => setShowEmojiPicker(prev => !prev)}
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 18,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: showEmojiPicker
                    ? 'rgba(39,199,181,0.22)'
                    : (isDark ? 'rgba(255,255,255,0.08)' : '#f1f5f9'),
                }}
                accessibilityLabel="More emojis"
              >
                <Text style={{ fontSize: 16, fontWeight: '700', color: isDark ? '#e2e8f0' : '#334155' }}>☺+</Text>
              </TouchableOpacity>

              {/* Delete button ONLY for own / admin-moderated messages (no 3 dots on incoming messages) */}
              {(String(reactionTargetMsg?.senderId) === String(myId) || user?.role === 'admin') ? (
                <TouchableOpacity
                  onPress={() => {
                    const target = reactionTargetMsg;
                    setReactionTargetMsg(null);
                    setShowEmojiPicker(false);
                    if (!target) return;
                    RNAlert.alert('Message Options', 'Delete this chat message for everyone?', [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Delete',
                        style: 'destructive',
                        onPress: () => {
                          socketRef.current?.emit('delete-community-message', { messageId: target._id });
                          deleteChatMessage(target._id).catch(() => {});
                          setMessages(prev => prev.filter(m => String(m._id) !== String(target._id)));
                        },
                      },
                    ]);
                  }}
                  style={{
                    width: 34,
                    height: 36,
                    borderRadius: 18,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                  accessibilityLabel="Delete message"
                >
                  <SteelDustbin size={16} color="#ef4444" />
                </TouchableOpacity>
              ) : null}
            </View>

            {/* Extended Emoji Tray */}
            {showEmojiPicker && (
              <View style={{
                marginTop: 10,
                backgroundColor: isDark ? '#142536' : '#ffffff',
                borderRadius: 16,
                padding: 12,
                borderWidth: 1,
                borderColor: isDark ? '#223A54' : '#cbd5e1',
                flexDirection: 'row',
                flexWrap: 'wrap',
                justifyContent: 'center',
                gap: 8,
              }}>
                {EXTENDED_REACTION_EMOJIS.map((em) => (
                  <TouchableOpacity
                    key={em}
                    onPress={() => handleReact(reactionTargetMsg?._id, em)}
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 10,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : '#f8fafc',
                    }}
                  >
                    <Text style={{ fontSize: 22 }}>{em}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </KeyboardAvoidingView>
  );
}

// ── Main Screen ───────────────────────────────────────────────────
export default function CommunityScreen({ navigation }) {
  const { user, profileHydrated, refreshUser } = useAuth();
  const { isDark } = useTheme();
  const sitcomLounge = getCollegeSitcomLounge(user?.college);
  const isVerifiedCommunityUser = user?.kycStatus === 'approved' || user?.role === 'admin';
  const [activeTab, setActiveTab] = useState(0);
  const [tabCounts, setTabCounts] = useState({ unreadPosts: 0, unreadChat: 0 });

  useEffect(() => {
    if (!isVerifiedCommunityUser) return;
    resetTabUnread(activeTab === 0 ? 'posts' : 'chat');
    const unsub = subscribeToTabUnreadCounts((counts) => {
      setTabCounts(counts);
    });
    return () => unsub();
  }, [activeTab, isVerifiedCommunityUser]);

  // Count unread college chat messages received while user was away
  useEffect(() => {
    if (!isVerifiedCommunityUser || !user?.college || activeTab === 1) return;
    const uid = String(user?._id || user?.userId || user?.id || '');
    if (!uid) return;
    resolveCollegeChatLastSeen(user)
      .then(async (lastSeen) => {
        const msgs = await getChatMessages(user.college).catch(() => []);
        if (!Array.isArray(msgs)) return;
        const unread = msgs.filter(m => {
          const sender = String(m.senderId?._id || m.senderId || '');
          const createdMs = m.createdAt ? new Date(m.createdAt).getTime() : 0;
          return sender && sender !== uid && createdMs > lastSeen;
        }).length;
        syncCollegeChatUnread(unread, true);
      })
      .catch(() => {});
  }, [isVerifiedCommunityUser, user?.college, user?._id, user?.userId, user?.id, activeTab]);

  // Update last-seen timestamp when leaving College Chat tab
  useEffect(() => {
    return () => {
      if (isVerifiedCommunityUser && activeTab === 1) resetTabUnread('chat');
    };
  }, [activeTab, isVerifiedCommunityUser]);

  const handleTabPress = (idx) => {
    setActiveTab(idx);
    resetTabUnread(idx === 0 ? 'posts' : 'chat');
  };

  if (!isVerifiedCommunityUser) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: isDark ? colors.bg : '#F4F7FA' }} edges={['top']}>
        <TopHeader title={sitcomLounge.name} subtitle={sitcomLounge.tag} showBack={true} />
        <View style={{ flex: 1, padding: 24, justifyContent: 'center', alignItems: 'center' }}>
          <Text style={{ fontSize: 48, marginBottom: 14 }}>🛡️</Text>
          <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 20, fontWeight: '800', textAlign: 'center', marginBottom: 8 }}>
            KYC Verification Required
          </Text>
          <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 13.5, textAlign: 'center', lineHeight: 20, marginBottom: 22 }}>
            Complete and verify your college KYC with your campus administrator before accessing Campus Community posts, Walk Together, or College Chat.
          </Text>
          <TouchableOpacity
            onPress={() => navigation.navigate('KYC')}
            style={{
              backgroundColor: colors.accent,
              paddingHorizontal: 22,
              paddingVertical: 13,
              borderRadius: radius.lg,
              width: '100%',
              alignItems: 'center',
              marginBottom: 10,
            }}
          >
            <Text style={{ color: '#000', fontSize: 14, fontWeight: '800' }}>Complete KYC Verification →</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => (navigation?.canGoBack && navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Home'))}
            style={{
              borderWidth: 1,
              borderColor: isDark ? colors.border : '#cbd5e1',
              paddingHorizontal: 22,
              paddingVertical: 12,
              borderRadius: radius.lg,
              width: '100%',
              alignItems: 'center',
            }}
          >
            <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 14, fontWeight: '700' }}>← Back to Home</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  if (isVerifiedCommunityUser && !user?.college) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: isDark ? colors.bg : '#F4F7FA' }} edges={['top']}>
        <TopHeader title={sitcomLounge.name} subtitle={sitcomLounge.tag} showBack={true} />
        <View style={{ flex: 1, padding: 24, justifyContent: 'center', alignItems: 'center' }}>
          <ActivityIndicator size="large" color={colors.accent} style={{ marginBottom: 14 }} />
          <Text style={{ color: isDark ? '#F8FAFC' : '#102A43', fontSize: 18, fontWeight: '800', textAlign: 'center', marginBottom: 8 }}>
            {profileHydrated ? 'Campus Profile Unavailable' : 'Syncing Campus Community…'}
          </Text>
          <Text style={{ color: isDark ? colors.text2 : '#475569', fontSize: 13.5, textAlign: 'center', lineHeight: 20, marginBottom: 20 }}>
            {profileHydrated
              ? 'We could not load your campus details right now. Connect to the internet and tap Retry.'
              : 'Loading your verified college details securely from the server…'}
          </Text>
          <TouchableOpacity
            onPress={() => typeof refreshUser === 'function' && refreshUser()}
            style={{
              backgroundColor: colors.accent,
              paddingHorizontal: 22,
              paddingVertical: 12,
              borderRadius: radius.lg,
              alignItems: 'center',
            }}
          >
            <Text style={{ color: '#000', fontSize: 14, fontWeight: '800' }}>🔄 Retry</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: isDark ? colors.bg : '#F4F7FA' }} edges={['top']}>
      <TopHeader 
        title={sitcomLounge.name} 
        subtitle={sitcomLounge.tag} 
        showBack={true} 
      />

      {/* Tabs with unopened count badges */}
      <View style={[styles.tabBar, { backgroundColor: isDark ? colors.surface : '#ffffff', borderBottomColor: isDark ? colors.border : '#e2e8f0' }]}>
        {TABS.map((tab, i) => {
          const count = i === 0 ? tabCounts.unreadPosts : tabCounts.unreadChat;
          return (
            <TouchableOpacity
              key={tab}
              style={[styles.tab, activeTab === i && styles.tabActive, { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }]}
              onPress={() => handleTabPress(i)}
            >
              <Text style={[styles.tabText, activeTab === i && styles.tabTextActive]}>{tab}</Text>
              {count > 0 && (
                <View style={{
                  backgroundColor: colors.accent,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 10,
                  minWidth: 20,
                  alignItems: 'center',
                  justifyContent: 'center'
                }}>
                  <Text style={{ color: colors.btnText, fontSize: 11, fontWeight: '900' }}>
                    {count > 9 ? '9+' : count}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Content */}
      <View style={{ flex: 1 }}>
        {activeTab === 0 ? <PostsTab user={user} /> : <CollegeChatTab user={user} />}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  editorModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.85)',
    justifyContent: 'center',
    padding: 20,
  },
  editorModalCard: {
    borderRadius: radius.xxl,
    borderWidth: 1.5,
    padding: 18,
  },
  editorModalTitle: {
    fontSize: 17,
    fontWeight: '800',
  },
  editorCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editorPreviewBox: {
    width: '100%',
    height: 270,
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  editorButtonsRow: {
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'space-between',
  },
  editorBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 11,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  editorConfirmBtn: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  editorBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  tabBar:  { flexDirection: 'row', backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border },
  tab:     { flex: 1, paddingVertical: 14, alignItems: 'center' },
  tabActive: { borderBottomWidth: 2, borderBottomColor: colors.accent },
  tabText:   { color: colors.text2, fontSize: 14, fontWeight: '600' },
  tabTextActive: { color: colors.accent },

  // Sitcom styles removed

  composeCard: {
    backgroundColor: colors.surface, borderRadius: radius.xl,
    borderWidth: 1, borderColor: colors.border, padding: spacing.md, marginBottom: spacing.md,
  },
  typeChip: { borderRadius: radius.full, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 10, paddingVertical: 5 },
  typeChipActive:     { borderColor: colors.accent, backgroundColor: colors.accentDim },
  typeChipText:       { color: colors.text2, fontSize: 12 },
  typeChipTextActive: { color: colors.accent },
  composeInput: {
    color: colors.text, fontSize: 14, lineHeight: 20, minHeight: 70,
    backgroundColor: colors.surface2, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.border,
    padding: 10, textAlignVertical: 'top',
  },
  checkbox: {
    width: 18, height: 18, borderRadius: 4, borderWidth: 2,
    borderColor: colors.border, alignItems: 'center', justifyContent: 'center',
  },
  checkboxActive: { backgroundColor: colors.accent, borderColor: colors.accent },

  postCard: {
    backgroundColor: colors.surface, borderRadius: radius.xl,
    borderWidth: 1, borderColor: colors.border,
    padding: spacing.md, marginBottom: 12,
  },
  postCategoryBadge: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
  postCategoryBadgeText: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  deleteBadgeBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: 'rgba(255,82,82,0.1)',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.red + '44',
  },
  postFooterRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.06)',
  },

  replyInput: {
    backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.border,
    borderRadius: radius.md, color: colors.text, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13,
  },
  replyBtn: {
    backgroundColor: colors.accent, borderRadius: radius.md,
    paddingHorizontal: 14, paddingVertical: 8, justifyContent: 'center',
  },
  reply: {
    backgroundColor: colors.surface2, borderRadius: radius.md,
    padding: 8, marginTop: 6,
  },

  msgRow:   { marginBottom: 10, alignItems: 'flex-start' },
  msgRowMe: { alignItems: 'flex-end' },
  msgBubble: {
    backgroundColor: colors.surface2, borderRadius: radius.lg,
    borderTopLeftRadius: 4, padding: 10, maxWidth: '80%',
  },
  msgBubbleMe: {
    backgroundColor: colors.accent,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: 4,
  },
  msgText:   { color: colors.text, fontSize: 14, lineHeight: 19 },
  msgTextMe: { color: '#000' },

  chatInput: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#0c121e', borderTopWidth: 1.5, borderTopColor: '#1c2638',
    paddingHorizontal: 12, paddingVertical: 10,
  },
  chatTextInput: {
    flex: 1, backgroundColor: '#162235', borderRadius: 22,
    paddingHorizontal: 16, paddingVertical: 10,
    color: '#ffffff', fontSize: 15, minHeight: 44, maxHeight: 110,
    borderWidth: 1.5, borderColor: '#26344d',
  },
  sendBtn: {
    width: 38, height: 38, borderRadius: 19,
    backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center',
  },
  attachmentPreviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
    borderRadius: radius.md,
    padding: 8,
    marginBottom: 10,
  },
  attachmentPreviewThumb: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    backgroundColor: '#21262d',
  },
  attachmentPreviewName: {
    color: '#e6edf3',
    fontSize: 12,
    fontWeight: '700',
  },
  attachmentPreviewSub: {
    color: '#8b949e',
    fontSize: 10,
    marginTop: 2,
  },
  cropActionBtn: {
    backgroundColor: 'rgba(0, 168, 150,0.15)',
    borderWidth: 1,
    borderColor: colors.accent,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: radius.md,
    marginRight: 6,
  },
  attachTickBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.green,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 8,
  },
  inlineStagingBtn: {
    width: 30,
    height: 30,
    borderRadius: 6,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    marginLeft: 4,
  },
  removeAttachmentBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(255,82,82,0.15)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  removeAttachmentText: {
    color: '#ff5252',
    fontSize: 12,
    fontWeight: '800',
  },
  composeToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#21262d',
  },
  attachMainBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.accentDim,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.accent + '44',
  },
  attachMainIcon: {
    fontSize: 15,
  },
  attachMainText: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '700',
  },
  postAttachmentImage: {
    width: '100%',
    height: 190,
    borderRadius: radius.md,
    marginBottom: 10,
    backgroundColor: '#161b22',
  },

  /* Attach Modal Styles */
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'flex-end',
    padding: spacing.md,
    paddingBottom: 28,
  },
  attachModalCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  attachModalTitle: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '800',
    marginBottom: 4,
  },
  attachModalSub: {
    color: colors.text2,
    fontSize: 12,
    marginBottom: 16,
  },
  attachModalOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.surface2,
    borderRadius: radius.lg,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: colors.border,
  },
  attachIconWrap: {
    width: 42,
    height: 42,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachOptionTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  attachOptionSub: {
    color: colors.text3,
    fontSize: 11,
    marginTop: 2,
  },
  attachModalCancelBtn: {
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 4,
  },
  attachModalCancelText: {
    color: colors.text3,
    fontSize: 13.5,
    fontWeight: '600',
  },
  chatDocCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    marginVertical: 4,
  },
  chatDocName: {
    fontSize: 13,
    fontWeight: '700',
  },
  chatDocMeta: {
    fontSize: 10,
    marginTop: 2,
  },
  chatFilePreviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderTopWidth: 1,
  },
  chatFileName: {
    fontSize: 13,
    fontWeight: '700',
  },
});
