import { useTheme } from '../context/ThemeContext';
// Shared reusable components used across all screens
import React, { useState } from 'react';
import {
  View, Text, TouchableOpacity, TextInput, ActivityIndicator,
  StyleSheet, Platform,
} from 'react-native';
import { colors, radius, spacing, commonStyles } from '../theme';

// ── Button ────────────────────────────────────────────
export function Btn({ label, onPress, variant = 'primary', loading = false, disabled = false, style, textStyle, icon }) {
  const { isDark, colors: tc } = useTheme();
  const isPrimary  = variant === 'primary';
  const isOutline  = variant === 'outline';
  const isGhost    = variant === 'ghost';
  const isDanger   = variant === 'danger';

  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled || loading}
      activeOpacity={0.75}
      style={[
        styles.btn,
        isPrimary && { backgroundColor: tc?.accent || '#00a896' },
        isOutline && [styles.btnOutline, { borderColor: isDark ? (tc?.border2 || '#2F6294') : '#A8BACD' }],
        isGhost   && styles.btnGhost,
        isDanger  && styles.btnDanger,
        (disabled || loading) && styles.btnDisabled,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={isPrimary || isDanger ? '#ffffff' : (tc?.accent || '#00a896')} size="small" />
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {icon && <Text style={{ fontSize: 16 }}>{icon}</Text>}
          <Text
            style={[
              styles.btnText,
              isPrimary && styles.btnPrimaryText,
              isOutline && [styles.btnOutlineText, { color: isDark ? '#ffffff' : '#12345A' }],
              isGhost   && [styles.btnGhostText, { color: isDark ? '#C5D4E4' : '#435D7A' }],
              isDanger  && styles.btnDangerText,
              textStyle,
            ]}
            numberOfLines={1}
            adjustsFontSizeToFit={Platform.OS === 'ios'}
            minimumFontScale={0.85}
          >
            {label}
          </Text>
        </View>
      )}
    </TouchableOpacity>
  );
}

// ── Input ─────────────────────────────────────────────
export function Input({ label, error, icon, rightIcon, isPassword, style, containerStyle, secureTextEntry, forceDark = false, ...props }) {
  const [showPassword, setShowPassword] = useState(false);
  const themeCtx = useTheme();
  const isDark = forceDark || (themeCtx?.isDark ?? true);
  const isSecure = isPassword ? !showPassword : secureTextEntry;

  return (
    <View style={[{ marginBottom: spacing.md }, containerStyle]}>
      {label && <Text style={[styles.label, { color: isDark ? colors.text2 : '#475569' }]}>{label}</Text>}
      <View style={[
        styles.inputWrap,
        {
          backgroundColor: isDark ? '#173F6B' : '#ffffff',
          borderColor: error ? colors.red : (isDark ? '#26344d' : '#cbd5e1'),
        }
      ]}>
        {icon && <Text style={styles.inputIcon}>{icon}</Text>}
        <TextInput
          style={[
            styles.input,
            { color: isDark ? '#ffffff' : '#12345A' },
            icon && { paddingLeft: 40 },
            (rightIcon || isPassword) && { paddingRight: isPassword ? 48 : 44 },
            style
          ]}
          placeholderTextColor={isDark ? colors.text3 : '#94a3b8'}
          cursorColor="#00a896"
          selectionColor="rgba(0, 168, 150,0.3)"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          textContentType={isPassword ? 'none' : (props.textContentType || 'none')}
          autoComplete={isPassword ? 'off' : (props.autoComplete || 'off')}
          secureTextEntry={isSecure}
          {...props}
        />
        {isPassword ? (
          <TouchableOpacity
            style={styles.rightIcon}
            onPress={() => setShowPassword(s => !s)}
            activeOpacity={0.7}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <View style={styles.passToggleBadge}>
              <Text style={{ fontSize: 16 }}>{showPassword ? '🙈' : '👁️'}</Text>
            </View>
          </TouchableOpacity>
        ) : rightIcon ? (
          <View style={styles.rightIcon}>{rightIcon}</View>
        ) : null}
      </View>
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
    </View>
  );
}

// ── Card ──────────────────────────────────────────────
export function Card({ children, style, onPress }) {
  const { isDark } = useTheme();
  const cardTheme = {
    backgroundColor: isDark ? '#12345A' : '#ffffff',
    borderColor: isDark ? '#214E7A' : '#e2e8f0',
  };
  if (onPress) {
    return (
      <TouchableOpacity style={[styles.card, cardTheme, style]} onPress={onPress} activeOpacity={0.8}>
        {children}
      </TouchableOpacity>
    );
  }
  return <View style={[styles.card, cardTheme, style]}>{children}</View>;
}

// ── Badge ─────────────────────────────────────────────
export function Badge({ label, color = colors.accent, style }) {
  return (
    <View style={[styles.badge, { backgroundColor: color + '22', borderColor: color + '55' }, style]}>
      <Text style={[styles.badgeText, { color }]}>{label}</Text>
    </View>
  );
}

// ── Alert ─────────────────────────────────────────────
export function Alert({ message, type = 'error' }) {
  if (!message) return null;
  const bg = type === 'success' ? colors.greenDim : type === 'warning' ? colors.accentDim : colors.redDim;
  const fg = type === 'success' ? colors.green    : type === 'warning' ? colors.accent    : colors.red;
  return (
    <View style={[styles.alert, { backgroundColor: bg, borderColor: fg + '44' }]}>
      <Text style={{ color: fg, fontSize: 13 }}>{message}</Text>
    </View>
  );
}

// ── SectionHeader ────────────────────────────────────
export function SectionHeader({ title, subtitle }) {
  return (
    <View style={{ marginBottom: spacing.md }}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {subtitle && <Text style={{ color: colors.text2, fontSize: 13, marginTop: 2 }}>{subtitle}</Text>}
    </View>
  );
}

// ── Divider ───────────────────────────────────────────
export function Divider({ label }) {
  if (!label) return <View style={styles.divider} />;
  return (
    <View style={styles.dividerRow}>
      <View style={styles.dividerLine} />
      <Text style={styles.dividerLabel}>{label}</Text>
      <View style={styles.dividerLine} />
    </View>
  );
}

// ── EmptyState ────────────────────────────────────────
export function EmptyState({ icon, title, subtitle, action, actionLabel }) {
  const { isDark } = useTheme();
  return (
    <View style={styles.emptyState}>
      <Text style={{ fontSize: 52, marginBottom: 12 }}>{icon}</Text>
      <Text style={[styles.emptyTitle, { color: isDark ? colors.text : '#12345A' }]}>{title}</Text>
      {subtitle && <Text style={[styles.emptySubtitle, { color: isDark ? colors.text2 : '#475569' }]}>{subtitle}</Text>}
      {action && actionLabel && (
        <Btn label={actionLabel} onPress={action} style={{ marginTop: 20, minWidth: 160 }} />
      )}
    </View>
  );
}

// ── Toggle pill ───────────────────────────────────────
export function TogglePill({ options, value, onChange }) {
  const { isDark, colors: themeColors } = useTheme();
  return (
    <View style={[
      styles.toggleRow,
      {
        backgroundColor: isDark ? '#173F6B' : '#f1f5f9',
        borderColor: isDark ? '#26344d' : '#cbd5e1',
        borderWidth: 1,
      }
    ]}>
      {options.map(opt => {
        const isSel = value === opt.value;
        return (
          <TouchableOpacity
            key={opt.value}
            onPress={() => onChange(opt.value)}
            style={[
              styles.togglePill,
              {
                backgroundColor: isSel ? themeColors.accent : (isDark ? 'transparent' : '#ffffff'),
                borderWidth: isSel ? 0 : (isDark ? 0 : 1),
                borderColor: isDark ? 'transparent' : '#cbd5e1',
              }
            ]}
          >
            {opt.icon && <Text style={{ fontSize: 13, marginRight: 4 }}>{opt.icon}</Text>}
            <Text style={[
              styles.togglePillText,
              { color: isDark ? '#C5D4E4' : '#435D7A' },
              isSel && { color: '#ffffff', fontWeight: '800' }
            ]}>
              {opt.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────
const styles = StyleSheet.create({
  btn: {
    borderRadius: radius.md,
    paddingVertical: 13,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPrimary:     { backgroundColor: '#00a896' },
  btnOutline:     { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: colors.border2 },
  btnGhost:       { backgroundColor: 'transparent' },
  btnDanger:      { backgroundColor: colors.red },
  btnDisabled:    { opacity: 0.5 },
  btnText:        { fontSize: 15, fontWeight: '600' },
  btnPrimaryText: { color: '#ffffff', fontWeight: '700' },
  btnOutlineText: { color: colors.text },
  btnGhostText:   { color: colors.text2 },
  btnDangerText:  { color: '#fff', fontWeight: '700' },

  label: {
    color: colors.text2,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  inputWrap: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
  },
  inputIcon: {
    position: 'absolute',
    left: 12,
    fontSize: 15,
    zIndex: 1,
  },
  rightIcon: {
    position: 'absolute',
    right: 8,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 99,
    elevation: 10,
  },
  passToggleBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  passToggleText: {
    color: colors.accent,
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  input: {
    flex: 1,
    color: colors.text,
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === 'ios' ? 13 : 10,
    fontSize: 14,
  },
  errorText: {
    color: colors.red,
    fontSize: 12,
    marginTop: 4,
  },

  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },

  badge: {
    borderRadius: radius.full,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 3,
    alignSelf: 'flex-start',
  },
  badgeText: { fontSize: 11, fontWeight: '700' },

  alert: {
    borderRadius: radius.md,
    borderWidth: 1,
    padding: 12,
    marginBottom: spacing.sm,
  },

  sectionTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },

  divider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: spacing.md,
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: spacing.md,
    gap: 10,
  },
  dividerLine: { flex: 1, height: 1, backgroundColor: colors.border },
  dividerLabel: { color: colors.text3, fontSize: 12 },

  emptyState: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: spacing.lg,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 8,
  },
  emptySubtitle: {
    color: colors.text2,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 20,
  },

  toggleRow: {
    flexDirection: 'row',
    backgroundColor: colors.surface2,
    borderRadius: radius.lg,
    padding: 4,
    gap: 4,
  },
  togglePill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: radius.md,
  },
  togglePillActive: { backgroundColor: colors.accent },
  togglePillText:   { color: colors.text2, fontSize: 13, fontWeight: '600' },
  togglePillTextActive: { color: '#000', fontWeight: '700' },
});
