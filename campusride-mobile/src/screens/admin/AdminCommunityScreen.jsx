import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, TextInput, TouchableOpacity, FlatList,
  ActivityIndicator, Alert as RNAlert, StyleSheet, Modal, RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { AdminHeader } from '../../components/admin/AdminHeader';
import SignedMediaImage, { openSignedMediaDocument } from '../../components/SignedMediaImage';
import SteelDustbin from '../../components/SteelDustbin';
import { uploadMediaAssetWithRetry } from '../../services/cloudinary';
import { getSharedSocket } from '../../hooks/useSocket';
import * as api from '../../services/api';

const ADMIN_QUICK_REACTIONS = ['👍', '❤️', '😆', '😮', '😢', '🙏'];

const POST_TYPES = [
  { value: 'general',  label: '💬 General' },
  { value: 'alert',    label: '🚨 Alert' },
  { value: 'tip',      label: '💡 Tip' },
  { value: 'question', label: '❓ Question' },
];

function formatCollegeChip(name) {
  if (!name) return '';
  if (name === '__all__') return '🌐 Global Only';
  if (name === 'all') return '🌐 All Colleges';
  return name.length > 26 ? `${name.slice(0, 24)}…` : name;
}

export function AdminCommunityScreen({ navigation }) {
  const [tab, setTab] = useState('posts'); // 'posts' | 'chat'
  const [colleges, setColleges] = useState([]); // [{ key, name, short, city }]
  const [viewFilter, setViewFilter] = useState('all'); // 'all' | '__all__' | '<collegeKey>'
  const [targetMode, setTargetMode] = useState('all'); // 'all' | 'specific'
  const [targetCollege, setTargetCollege] = useState('');
  const [anonymous, setAnonymous] = useState(false);

  // Posts state
  const [posts, setPosts] = useState([]);
  const [loadingPosts, setLoadingPosts] = useState(true);
  const [postContent, setPostContent] = useState('');
  const [postType, setPostType] = useState('alert');
  const [postAttachment, setPostAttachment] = useState(null);
  const [posting, setPosting] = useState(false);
  const [previewMedia, setPreviewMedia] = useState(null);

  // Chat state
  const [messages, setMessages] = useState([]);
  const [loadingChat, setLoadingChat] = useState(true);
  const [chatText, setChatText] = useState('');
  const [chatFile, setChatFile] = useState(null);
  const [sendingMsg, setSendingMsg] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reactionTargetMsg, setReactionTargetMsg] = useState(null);

  const flatRef = useRef(null);

  const loadColleges = useCallback(async () => {
    try {
      const res = await api.getCommunityColleges();
      const list = Array.isArray(res?.colleges) ? res.colleges : [];
      setColleges(list);
      if (list.length > 0 && !targetCollege) {
        setTargetCollege(list[0].key);
      }
    } catch {}
  }, [targetCollege]);

  const loadPosts = useCallback(async (filter = viewFilter) => {
    try {
      setLoadingPosts(true);
      const data = await api.getCommunityPosts('community', filter);
      setPosts(Array.isArray(data) ? data : []);
    } catch (e) {
      RNAlert.alert('Load Error', e?.message || 'Could not load community posts');
    } finally {
      setLoadingPosts(false);
    }
  }, [viewFilter]);

  const loadMessages = useCallback(async (filter = viewFilter) => {
    try {
      setLoadingChat(true);
      const data = await api.getChatMessages(filter || 'all');
      setMessages(Array.isArray(data) ? data : []);
    } catch (e) {
      RNAlert.alert('Load Error', e?.message || 'Could not load chat messages');
    } finally {
      setLoadingChat(false);
    }
  }, [viewFilter]);

  useEffect(() => {
    loadColleges();
  }, []);

  useEffect(() => {
    loadPosts(viewFilter);
    loadMessages(viewFilter);
  }, [viewFilter]);

  useEffect(() => {
    let active = true;
    let sock = null;
    const onReaction = ({ messageId, reactions } = {}) => {
      if (!active || !messageId || !Array.isArray(reactions)) return;
      setMessages((prev) => prev.map((m) => (
        String(m._id) === String(messageId) ? { ...m, reactions } : m
      )));
    };
    getSharedSocket()
      .then((s) => {
        if (!active || !s) return;
        sock = s;
        s.on('community-message-reaction', onReaction);
      })
      .catch(() => {});
    return () => {
      active = false;
      sock?.off('community-message-reaction', onReaction);
    };
  }, []);

  const handleReactMessage = async (messageId, emoji) => {
    if (!messageId || !emoji) return;
    setReactionTargetMsg(null);
    try {
      const res = await api.reactToChatMessage(messageId, emoji);
      if (Array.isArray(res?.reactions)) {
        setMessages((prev) => prev.map((m) => (
          String(m._id) === String(messageId) ? { ...m, reactions: res.reactions } : m
        )));
      }
    } catch {}
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([loadColleges(), loadPosts(viewFilter), loadMessages(viewFilter)]);
    setRefreshing(false);
  };

  const resolvedPostCollege = targetMode === 'all' ? '__all__' : (targetCollege || colleges[0]?.key || '__all__');

  const handlePickPostImage = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (perm.status !== 'granted') {
        RNAlert.alert('Permission needed', 'Allow photo library access to attach an image.');
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.8 });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      setPosting(true);
      const uploaded = await uploadMediaAssetWithRetry(asset.uri, {
        type: 'image',
        visibility: 'college',
        college: resolvedPostCollege,
      });
      setPostAttachment({
        publicId: uploaded.publicId,
        resourceType: uploaded.resourceType || 'image',
        type: 'image',
        name: asset.fileName || `admin_post_${Date.now()}.jpg`,
      });
    } catch (e) {
      RNAlert.alert('Upload Failed', e?.message || 'Could not attach image.');
    } finally {
      setPosting(false);
    }
  };

  const handleCreatePost = async () => {
    if (!postContent.trim() && !postAttachment) {
      RNAlert.alert('Required', 'Write a message or attach an image to post.');
      return;
    }
    if (targetMode === 'specific' && !resolvedPostCollege) {
      RNAlert.alert('Select College', 'Pick a target college or switch to All Colleges.');
      return;
    }
    setPosting(true);
    try {
      const created = await api.createCommunityPost({
        content: postContent.trim() || 'Campus announcement',
        type: postType,
        anonymous,
        targetScope: targetMode === 'all' ? 'all' : 'college',
        college: resolvedPostCollege,
        attachments: postAttachment ? [postAttachment] : [],
      });
      setPostContent('');
      setPostAttachment(null);
      if (created?._id) {
        setPosts((prev) => [created, ...prev]);
      }
      RNAlert.alert(
        'Posted ✓',
        targetMode === 'all'
          ? 'Broadcast post published to ALL colleges.'
          : `Post published to ${resolvedPostCollege}.`
      );
    } catch (e) {
      RNAlert.alert('Post Failed', e?.message || 'Could not create community post');
    } finally {
      setPosting(false);
    }
  };

  const handleDeletePost = (postId) => {
    RNAlert.alert('Delete Post', 'Remove this post permanently?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.deleteCommunityPost(postId);
            setPosts((prev) => prev.filter((p) => String(p._id) !== String(postId)));
          } catch (e) {
            RNAlert.alert('Error', e?.message || 'Could not delete post');
          }
        },
      },
    ]);
  };

  const handlePickChatPdf = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'application/*'],
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      setChatFile({ uri: asset.uri, name: asset.name || 'document.pdf', size: asset.size || 0 });
    } catch (e) {
      RNAlert.alert('Error', e?.message || 'Could not select document.');
    }
  };

  const handleSendChat = async () => {
    const clean = chatText.trim();
    if ((!clean && !chatFile) || sendingMsg) return;
    if (targetMode === 'specific' && !resolvedPostCollege) {
      RNAlert.alert('Select College', 'Pick a target college or switch to All Colleges.');
      return;
    }

    setSendingMsg(true);
    try {
      let filePayload = null;
      if (chatFile) {
        const uploaded = await uploadMediaAssetWithRetry(chatFile.uri, {
          type: 'pdf',
          visibility: 'college',
          college: resolvedPostCollege,
        });
        filePayload = {
          publicId: uploaded.publicId,
          resourceType: uploaded.resourceType || 'raw',
          name: chatFile.name,
          size: chatFile.size,
          fileType: 'pdf',
        };
      }
      const saved = await api.sendChatMessage(
        clean,
        anonymous,
        filePayload,
        resolvedPostCollege,
        targetMode === 'all' ? 'all' : 'college'
      );
      if (saved?._id) {
        setMessages((prev) => [...prev, saved]);
        setTimeout(() => flatRef.current?.scrollToEnd({ animated: true }), 100);
      }
      setChatText('');
      setChatFile(null);
    } catch (e) {
      RNAlert.alert('Send Failed', e?.message || 'Could not send chat message');
    } finally {
      setSendingMsg(false);
    }
  };

  const handleDeleteMessage = (msgId) => {
    RNAlert.alert('Delete Message', 'Delete this chat message for everyone?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.deleteChatMessage(msgId);
            setMessages((prev) => prev.filter((m) => String(m._id) !== String(msgId)));
          } catch (e) {
            RNAlert.alert('Error', e?.message || 'Could not delete message');
          }
        },
      },
    ]);
  };

  return (
    <SafeAreaView style={styles.safe}>
      <AdminHeader
        badge="MULTI-CAMPUS MODERATION"
        title="Campus Community"
        subtitle="Inspect any college, post/chat globally, or toggle anonymous"
        showBack={true}
        onBack={() => navigation.goBack()}
      />

      {/* Top View Scope Filter */}
      <View style={styles.filterWrap}>
        <Text style={styles.filterLabel}>VIEWING CAMPUS:</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
          {['all', '__all__', ...colleges.map((c) => c.key)].map((cKey) => {
            const active = viewFilter === cKey;
            const matchObj = colleges.find((c) => c.key === cKey);
            const label = cKey === 'all' ? '🌐 All Colleges' : cKey === '__all__' ? '📢 Global Only' : formatCollegeChip(matchObj?.name || cKey);
            return (
              <TouchableOpacity
                key={cKey}
                style={[styles.chip, active && styles.chipActive]}
                onPress={() => setViewFilter(cKey)}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* Posts / Chat Tabs */}
      <View style={styles.tabRow}>
        <TouchableOpacity style={[styles.tabBtn, tab === 'posts' && styles.tabBtnActive]} onPress={() => setTab('posts')}>
          <Text style={[styles.tabText, tab === 'posts' && styles.tabTextActive]}>📝 Campus Posts ({posts.length})</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.tabBtn, tab === 'chat' && styles.tabBtnActive]} onPress={() => setTab('chat')}>
          <Text style={[styles.tabText, tab === 'chat' && styles.tabTextActive]}>💬 Campus Chat ({messages.length})</Text>
        </TouchableOpacity>
      </View>

      {/* Shared Target Audience + Anonymous Controls */}
      <View style={styles.composerMeta}>
        <View style={styles.metaRow}>
          <TouchableOpacity
            style={[styles.modeBtn, targetMode === 'all' && styles.modeBtnActive]}
            onPress={() => setTargetMode('all')}
          >
            <Text style={[styles.modeBtnText, targetMode === 'all' && styles.modeBtnTextActive]}>🌐 Target: All Colleges</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.modeBtn, targetMode === 'specific' && styles.modeBtnActive]}
            onPress={() => setTargetMode('specific')}
          >
            <Text style={[styles.modeBtnText, targetMode === 'specific' && styles.modeBtnTextActive]}>🎯 Specific College</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.anonBtn, anonymous && styles.anonBtnActive]}
            onPress={() => setAnonymous((a) => !a)}
          >
            <Text style={[styles.anonText, anonymous && styles.anonTextActive]}>
              {anonymous ? '🎭 Anonymous ON' : '👤 Named'}
            </Text>
          </TouchableOpacity>
        </View>

        {targetMode === 'specific' && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
            {colleges.length === 0 ? (
              <Text style={styles.noCollegesHint}>No approved colleges found yet</Text>
            ) : colleges.map((c) => {
              const sel = targetCollege === c.key;
              return (
                <TouchableOpacity
                  key={c.key}
                  style={[styles.targetChip, sel && styles.targetChipActive]}
                  onPress={() => setTargetCollege(c.key)}
                >
                  <Text style={[styles.targetChipText, sel && styles.targetChipTextActive]}>🏫 {c.name}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        )}
      </View>

      {tab === 'posts' ? (
        <ScrollView
          style={styles.body}
          contentContainerStyle={styles.bodyContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#27C7B5" />}
        >
          {/* Admin Post Composer */}
          <View style={styles.card}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
              {POST_TYPES.map((t) => (
                <TouchableOpacity
                  key={t.value}
                  style={[styles.typeChip, postType === t.value && styles.typeChipActive]}
                  onPress={() => setPostType(t.value)}
                >
                  <Text style={[styles.typeChipText, postType === t.value && styles.typeChipTextActive]}>{t.label}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TextInput
              style={styles.input}
              placeholder={targetMode === 'all' ? 'Post an announcement to ALL colleges...' : `Post to ${resolvedPostCollege}...`}
              placeholderTextColor="#64748b"
              multiline
              value={postContent}
              onChangeText={setPostContent}
              maxLength={500}
            />
            {postAttachment ? (
              <View style={styles.attPreview}>
                <Text style={styles.attName} numberOfLines={1}>🖼️ {postAttachment.name}</Text>
                <TouchableOpacity onPress={() => setPostAttachment(null)}>
                  <Text style={{ color: '#ef4444', fontWeight: '800' }}>✕</Text>
                </TouchableOpacity>
              </View>
            ) : null}
            <View style={styles.composerActions}>
              <TouchableOpacity style={styles.attachBtn} onPress={handlePickPostImage} disabled={posting}>
                <Text style={styles.attachBtnText}>📷 Photo</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.publishBtn} onPress={handleCreatePost} disabled={posting}>
                {posting ? <ActivityIndicator size="small" color="#0B1623" /> : <Text style={styles.publishBtnText}>Publish Post</Text>}
              </TouchableOpacity>
            </View>
          </View>

          {loadingPosts ? (
            <ActivityIndicator color="#27C7B5" style={{ marginTop: 30 }} />
          ) : posts.length === 0 ? (
            <Text style={styles.emptyText}>No posts match this campus filter.</Text>
          ) : posts.map((p) => (
            <View key={p._id} style={styles.card}>
              <View style={styles.postHeader}>
                <View style={styles.badgeRow}>
                  <View style={styles.collegeBadge}>
                    <Text style={styles.collegeBadgeText}>
                      {p.college === '__all__' ? '🌐 ALL COLLEGES' : `🏫 ${String(p.college || '').toUpperCase()}`}
                    </Text>
                  </View>
                  <View style={styles.catBadge}>
                    <Text style={styles.catBadgeText}>{String(p.type || 'general').toUpperCase()}</Text>
                  </View>
                  {p.anonymous && (
                    <View style={styles.anonTag}>
                      <Text style={styles.anonTagText}>🎭 Anonymous</Text>
                    </View>
                  )}
                </View>
                <TouchableOpacity onPress={() => handleDeletePost(p._id)} style={{ padding: 4 }}>
                  <SteelDustbin size={14} />
                </TouchableOpacity>
              </View>
              <Text style={styles.postContent}>{p.content}</Text>
              {Array.isArray(p.attachments) && p.attachments.map((att, idx) => (att?.publicId || att?.url) ? (
                <TouchableOpacity key={idx} onPress={() => setPreviewMedia(att)} style={{ marginTop: 8, borderRadius: 10, overflow: 'hidden' }}>
                  <SignedMediaImage media={att} fallbackType="image" style={{ width: '100%', height: 190 }} resizeMode="contain" />
                </TouchableOpacity>
              ) : null)}
              <Text style={styles.postMeta}>
                Author: {p.author?.name || 'Admin'} {p.anonymous ? '(shown as Anonymous to students)' : ''} · Likes: {p.likes || 0} · Replies: {p.replies?.length || 0}
              </Text>
            </View>
          ))}
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }}>
          {loadingChat ? (
            <ActivityIndicator color="#27C7B5" style={{ marginTop: 40, flex: 1 }} />
          ) : (
            <FlatList
              ref={flatRef}
              data={messages}
              keyExtractor={(item, i) => String(item._id || i)}
              contentContainerStyle={{ padding: 14, gap: 10 }}
              ListEmptyComponent={<Text style={styles.emptyText}>No messages in this campus chat yet.</Text>}
              renderItem={({ item }) => (
                <TouchableOpacity
                  activeOpacity={0.9}
                  onLongPress={() => setReactionTargetMsg(item)}
                  delayLongPress={260}
                  style={styles.msgCard}
                >
                  <View style={styles.msgHead}>
                    <Text style={styles.msgScope}>
                      {item.college === '__all__' ? '🌐 ALL COLLEGES' : `🏫 ${String(item.college || '').toUpperCase()}`}
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <TouchableOpacity onPress={() => setReactionTargetMsg(item)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                        <Text style={{ color: '#cbd5e1', fontSize: 13 }}>☺</Text>
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => handleDeleteMessage(item._id)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                        <Text style={{ color: '#ef4444', fontSize: 12, fontWeight: '800' }}>🗑️</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                  <Text style={styles.msgSender}>
                    {item.anonymous ? '🎭 Anonymous' : item.senderName}
                    {item._adminSenderInfo ? ` · Audit: ${item._adminSenderInfo}` : ''}
                  </Text>
                  {item.message ? <Text style={styles.msgBody}>{item.message}</Text> : null}
                  {(item.fileAttachment?.publicId || item.fileAttachment?.url) ? (
                    <TouchableOpacity
                      style={styles.msgDoc}
                      onPress={() => openSignedMediaDocument(item.fileAttachment, 'raw').catch(() => RNAlert.alert('Error', 'Cannot open attachment'))}
                    >
                      <Text style={styles.msgDocText}>📄 {item.fileAttachment.name || 'Attachment'}</Text>
                    </TouchableOpacity>
                  ) : null}
                  {Array.isArray(item.reactions) && item.reactions.length > 0 && (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                      {item.reactions.map((r) => (
                        <TouchableOpacity
                          key={r.emoji}
                          onPress={() => handleReactMessage(item._id, r.emoji)}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            paddingHorizontal: 8,
                            paddingVertical: 3,
                            borderRadius: 99,
                            backgroundColor: r.reactedByMe ? 'rgba(39,199,181,0.2)' : '#0B1623',
                            borderWidth: 1,
                            borderColor: r.reactedByMe ? '#27C7B5' : '#223A54',
                          }}
                        >
                          <Text style={{ fontSize: 13 }}>{r.emoji}</Text>
                          <Text style={{ color: r.reactedByMe ? '#27C7B5' : '#cbd5e1', fontSize: 11, fontWeight: '700' }}>
                            {r.count}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </TouchableOpacity>
              )}
            />
          )}

          {chatFile ? (
            <View style={styles.attPreviewBar}>
              <Text style={styles.attName} numberOfLines={1}>📄 {chatFile.name}</Text>
              <TouchableOpacity onPress={() => setChatFile(null)}>
                <Text style={{ color: '#ef4444', fontWeight: '800' }}>✕</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          <View style={styles.chatComposer}>
            <TouchableOpacity style={styles.chatAttachBtn} onPress={handlePickChatPdf}>
              <Text style={{ fontSize: 16 }}>📎</Text>
            </TouchableOpacity>
            <TextInput
              style={styles.chatInput}
              placeholder={targetMode === 'all' ? 'Message ALL colleges...' : `Message ${resolvedPostCollege}...`}
              placeholderTextColor="#64748b"
              value={chatText}
              onChangeText={setChatText}
            />
            <TouchableOpacity style={styles.chatSendBtn} onPress={handleSendChat} disabled={sendingMsg}>
              {sendingMsg ? <ActivityIndicator size="small" color="#0B1623" /> : <Text style={styles.chatSendText}>Send</Text>}
            </TouchableOpacity>
          </View>
        </View>
      )}

      <Modal visible={Boolean(reactionTargetMsg)} transparent animationType="fade" onRequestClose={() => setReactionTargetMsg(null)}>
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => setReactionTargetMsg(null)}
          style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: 24 }}
        >
          <View style={{ flexDirection: 'row', backgroundColor: '#142536', borderRadius: 28, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: '#223A54', gap: 6 }}>
            {ADMIN_QUICK_REACTIONS.map((em) => (
              <TouchableOpacity
                key={em}
                onPress={() => handleReactMessage(reactionTargetMsg?._id, em)}
                style={{ width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 22 }}>{em}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      <Modal visible={Boolean(previewMedia)} transparent animationType="fade" onRequestClose={() => setPreviewMedia(null)}>
        <View style={styles.modalBg}>
          <TouchableOpacity style={styles.modalClose} onPress={() => setPreviewMedia(null)}>
            <Text style={{ color: '#fff', fontSize: 20, fontWeight: '900' }}>✕</Text>
          </TouchableOpacity>
          {previewMedia ? (
            <SignedMediaImage media={previewMedia} fallbackType="image" style={{ width: '94%', height: '78%' }} resizeMode="contain" placeholderBg="#000" />
          ) : null}
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#0B1623' },
  filterWrap: { paddingHorizontal: 14, paddingTop: 6, paddingBottom: 8 },
  filterLabel: { color: '#94a3b8', fontSize: 10, fontWeight: '800', letterSpacing: 0.8, marginBottom: 6 },
  chipRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 99, backgroundColor: '#142536', borderWidth: 1, borderColor: '#223A54' },
  chipActive: { backgroundColor: '#27C7B5', borderColor: '#27C7B5' },
  chipText: { color: '#cbd5e1', fontSize: 12, fontWeight: '700' },
  chipTextActive: { color: '#0B1623', fontWeight: '900' },
  tabRow: { flexDirection: 'row', marginHorizontal: 14, marginBottom: 8, backgroundColor: '#142536', borderRadius: 12, padding: 4, borderWidth: 1, borderColor: '#223A54' },
  tabBtn: { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 9 },
  tabBtnActive: { backgroundColor: '#27C7B5' },
  tabText: { color: '#94a3b8', fontSize: 12.5, fontWeight: '700' },
  tabTextActive: { color: '#0B1623', fontWeight: '900' },
  composerMeta: { paddingHorizontal: 14, paddingBottom: 8, gap: 8 },
  metaRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  modeBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#142536', borderWidth: 1, borderColor: '#223A54' },
  modeBtnActive: { backgroundColor: 'rgba(39,199,181,0.18)', borderColor: '#27C7B5' },
  modeBtnText: { color: '#94a3b8', fontSize: 11.5, fontWeight: '700' },
  modeBtnTextActive: { color: '#27C7B5', fontWeight: '800' },
  anonBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#142536', borderWidth: 1, borderColor: '#223A54' },
  anonBtnActive: { backgroundColor: 'rgba(139,92,246,0.2)', borderColor: '#a78bfa' },
  anonText: { color: '#94a3b8', fontSize: 11.5, fontWeight: '700' },
  anonTextActive: { color: '#ddd6fe', fontWeight: '800' },
  targetChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: '#102A43', borderWidth: 1, borderColor: '#223A54' },
  targetChipActive: { backgroundColor: '#27C7B5', borderColor: '#27C7B5' },
  targetChipText: { color: '#cbd5e1', fontSize: 11.5, fontWeight: '700' },
  targetChipTextActive: { color: '#0B1623', fontWeight: '900' },
  noCollegesHint: { color: '#64748b', fontSize: 12 },
  body: { flex: 1 },
  bodyContent: { padding: 14, gap: 12, paddingBottom: 32 },
  card: { backgroundColor: '#142536', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: '#223A54' },
  typeChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: '#0B1623', borderWidth: 1, borderColor: '#223A54', marginRight: 6 },
  typeChipActive: { borderColor: '#27C7B5', backgroundColor: 'rgba(39,199,181,0.15)' },
  typeChipText: { color: '#94a3b8', fontSize: 11.5, fontWeight: '700' },
  typeChipTextActive: { color: '#27C7B5', fontWeight: '800' },
  input: { backgroundColor: '#0B1623', borderRadius: 10, borderWidth: 1, borderColor: '#223A54', color: '#F8FAFC', padding: 12, minHeight: 72, textAlignVertical: 'top', fontSize: 13.5 },
  attPreview: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#0B1623', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, marginTop: 8 },
  attPreviewBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#142536', borderTopWidth: 1, borderColor: '#223A54', paddingHorizontal: 14, paddingVertical: 8 },
  attName: { color: '#cbd5e1', fontSize: 12, flex: 1, marginRight: 8 },
  composerActions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, gap: 10 },
  attachBtn: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 9, backgroundColor: '#0B1623', borderWidth: 1, borderColor: '#223A54' },
  attachBtnText: { color: '#cbd5e1', fontSize: 12.5, fontWeight: '700' },
  publishBtn: { flex: 1, paddingVertical: 10, borderRadius: 9, backgroundColor: '#27C7B5', alignItems: 'center' },
  publishBtnText: { color: '#0B1623', fontSize: 13, fontWeight: '900' },
  postHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, flex: 1 },
  collegeBadge: { backgroundColor: 'rgba(39,199,181,0.16)', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  collegeBadgeText: { color: '#27C7B5', fontSize: 10, fontWeight: '800' },
  catBadge: { backgroundColor: 'rgba(59,130,246,0.16)', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  catBadgeText: { color: '#60a5fa', fontSize: 10, fontWeight: '800' },
  anonTag: { backgroundColor: 'rgba(139,92,246,0.16)', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  anonTagText: { color: '#c4b5fd', fontSize: 10, fontWeight: '800' },
  postContent: { color: '#F8FAFC', fontSize: 14, lineHeight: 20 },
  postMeta: { color: '#94a3b8', fontSize: 11, marginTop: 10 },
  emptyText: { color: '#64748b', textAlign: 'center', marginTop: 36, fontSize: 13.5 },
  msgCard: { backgroundColor: '#142536', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#223A54' },
  msgHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  msgScope: { color: '#27C7B5', fontSize: 10.5, fontWeight: '800' },
  msgSender: { color: '#94a3b8', fontSize: 11, fontWeight: '700', marginBottom: 4 },
  msgBody: { color: '#F8FAFC', fontSize: 13.5, lineHeight: 19 },
  msgDoc: { marginTop: 6, backgroundColor: '#0B1623', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#223A54' },
  msgDocText: { color: '#38bdf8', fontSize: 12, fontWeight: '700' },
  chatComposer: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, backgroundColor: '#0B1623', borderTopWidth: 1, borderColor: '#223A54' },
  chatAttachBtn: { padding: 10, borderRadius: 10, backgroundColor: '#142536', borderWidth: 1, borderColor: '#223A54' },
  chatInput: { flex: 1, backgroundColor: '#142536', borderRadius: 10, borderWidth: 1, borderColor: '#223A54', color: '#F8FAFC', paddingHorizontal: 12, paddingVertical: 9, fontSize: 13.5 },
  chatSendBtn: { backgroundColor: '#27C7B5', borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10 },
  chatSendText: { color: '#0B1623', fontWeight: '900', fontSize: 13 },
  modalBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.94)', justifyContent: 'center', alignItems: 'center' },
  modalClose: { position: 'absolute', top: 44, right: 20, padding: 10, zIndex: 10 },
});
