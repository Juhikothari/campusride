import React, { useState, useEffect, useRef } from 'react';
import {
  Modal, View, Text, TouchableOpacity, TextInput, ActivityIndicator, StyleSheet,
  KeyboardAvoidingView, Platform, ScrollView,
} from 'react-native';
import { colors, radius } from '../theme';
import { useTheme } from '../context/ThemeContext';

export const CANCELLATION_REASONS = [
  'Change in Plans',
  'Found Another Ride',
  'Rider Delay',
  'Pickup or Destination Changed',
  'Safety Concerns',
  'Emergency / Personal Reason',
  'Other Reason',
];

export default function CancelReasonModal({
  visible,
  title = 'Cancel Booking',
  subtitle = 'Please tell us why you are cancelling this ride. This helps improve campus commute reliability.',
  confirmLabel = 'Confirm Cancel',
  loading = false,
  onClose,
  onConfirm,
}) {
  const { isDark } = useTheme();
  const scrollRef = useRef(null);
  const [selectedReason, setSelectedReason] = useState(CANCELLATION_REASONS[0]);
  const [customReason, setCustomReason] = useState('');

  useEffect(() => {
    if (visible) {
      setSelectedReason(CANCELLATION_REASONS[0]);
      setCustomReason('');
    }
  }, [visible]);

  const handleConfirm = () => {
    const finalReason =
      selectedReason === 'Other Reason'
        ? (customReason.trim() || 'Other Reason')
        : selectedReason;
    if (onConfirm) onConfirm(finalReason);
  };

  return (
    <Modal visible={Boolean(visible)} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.backdrop}>
          <View style={[styles.card, { backgroundColor: isDark ? colors.surface : '#ffffff', borderColor: isDark ? colors.border : '#cbd5e1' }]}>
            <ScrollView
              ref={scrollRef}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={true}
              style={{ maxHeight: 440 }}
              contentContainerStyle={{ paddingBottom: 6 }}
            >
              <Text style={[styles.title, { color: isDark ? colors.text : '#0f172a' }]}>{title}</Text>
              <Text style={styles.subtitle}>{subtitle}</Text>

              {CANCELLATION_REASONS.map(reason => {
                const active = selectedReason === reason;
                return (
                  <TouchableOpacity
                    key={reason}
                    onPress={() => {
                      setSelectedReason(reason);
                      if (reason === 'Other Reason') {
                        setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 120);
                      }
                    }}
                    style={[styles.optionRow, {
                      backgroundColor: active ? 'rgba(248,113,113,0.12)' : (isDark ? '#1a202c' : '#f8fafc'),
                      borderColor: active ? colors.red : (isDark ? colors.border : '#cbd5e1'),
                    }]}
                    activeOpacity={0.75}
                  >
                    <View style={[styles.radio, {
                      borderColor: active ? colors.red : colors.text3,
                      backgroundColor: active ? colors.red : 'transparent',
                    }]}>
                      {active && <View style={styles.radioInner} />}
                    </View>
                    <Text style={[styles.optionText, {
                      color: isDark ? colors.text : '#0f172a',
                      fontWeight: active ? '700' : '500',
                    }]}>
                      {reason}
                    </Text>
                  </TouchableOpacity>
                );
              })}

              {selectedReason === 'Other Reason' && (
                <TextInput
                  placeholder="Write brief reason..."
                  placeholderTextColor={colors.text3}
                  value={customReason}
                  onChangeText={setCustomReason}
                  onFocus={() => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 150)}
                  style={[styles.input, {
                    backgroundColor: isDark ? '#0d1117' : '#f1f5f9',
                    borderColor: isDark ? colors.border : '#cbd5e1',
                    color: isDark ? colors.text : '#0f172a',
                  }]}
                  multiline
                  numberOfLines={3}
                  maxLength={160}
                  textAlignVertical="top"
                />
              )}

              <View style={styles.btnRow}>
                <TouchableOpacity
                  onPress={onClose}
                  disabled={loading}
                  style={[styles.keepBtn, { borderColor: isDark ? colors.border : '#cbd5e1' }]}
                >
                  <Text style={[styles.keepBtnText, { color: isDark ? colors.text : '#0f172a' }]}>Keep Ride</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={handleConfirm}
                  disabled={loading}
                  style={styles.confirmBtn}
                >
                  {loading ? (
                    <ActivityIndicator color="#ffffff" size="small" />
                  ) : (
                    <Text style={styles.confirmBtnText}>{confirmLabel}</Text>
                  )}
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: 20,
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 12.5,
    color: colors.text2,
    marginBottom: 14,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: 8,
  },
  radio: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioInner: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#fff',
  },
  optionText: {
    fontSize: 13.5,
  },
  input: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 10,
    fontSize: 13,
    marginBottom: 12,
  },
  btnRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
  },
  keepBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
  },
  keepBtnText: {
    fontWeight: '700',
    fontSize: 13.5,
  },
  confirmBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: radius.md,
    backgroundColor: colors.red,
    alignItems: 'center',
  },
  confirmBtnText: {
    color: '#ffffff',
    fontWeight: '800',
    fontSize: 13.5,
  },
});
