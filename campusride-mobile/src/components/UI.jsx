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

  const primaryBg = tc?.accent || (isDark ? '#27C7B5' : '#007F73');
  const primaryFg = isDark ? '#0B1623' : '#FFFFFF';
  const dangerBg  = tc?.red || (isDark ? '#FF7070' : '#C93636');

  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled || loading}
      activeOpacity={0.75}
      style={[
        styles.btn,
        isPrimary && { backgroundColor: primaryBg },
        isOutline && [styles.btnOutline, { borderColor: isDark ? (tc?.border2 || '#314F70') : '#A8BACD' }],
        isGhost   && styles.btnGhost,
        isDanger  && { backgroundColor: dangerBg },
        (disabled || loading) && styles.btnDisabled,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={isPrimary ? primaryFg : (isDanger ? '#FFFFFF' : primaryBg)} size="small" />
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {icon && <Text style={{ fontSize: 16 }}>{icon}</Text>}
          <Text
            style={[
              styles.btnText,
              isPrimary && [styles.btnPrimaryText, { color: primaryFg }],
              isOutline && [styles.btnOutlineText, { color: isDark ? '#F8FAFC' : '#102A43' }],
              isGhost   && [styles.btnGhostText, { color: isDark ? '#CBD5E1' : '#486581' }],
              isDanger  && [styles.btnDangerText, { color: isDark ? '#0B1623' : '#FFFFFF' }],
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
  const accentCol = isDark ? '#27C7B5' : '#007F73';
  const errCol = isDark ? '#FF7070' : '#C93636';

  return (
    <View style={[{ marginBottom: spacing.md }, containerStyle]}>
      {label && <Text style={[styles.label, { color: isDark ? '#CBD5E1' : '#486581' }]}>{label}</Text>}
      <View style={[
        styles.inputWrap,
        {
          backgroundColor: isDark ? '#1B3047' : '#ffffff',
          borderColor: error ? errCol : (isDark ? '#223A54' : '#D1DCE8'),
        }
      ]}>
        {icon && <Text style={styles.inputIcon}>{icon}</Text>}
        <TextInput
          style={[
            styles.input,
            { color: isDark ? '#F8FAFC' : '#102A43' },
            icon && { paddingLeft: 40 },
            (rightIcon || isPassword) && { paddingRight: isPassword ? 48 : 44 },
            style
          ]}
          placeholderTextColor={isDark ? '#7D93AC' : '#627D98'}
          cursorColor={accentCol}
          selectionColor={isDark ? 'rgba(39,199,181,0.3)' : 'rgba(0,127,115,0.28)'}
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
    backgroundColor: isDark ? '#142536' : '#FFFFFF',
    borderColor: isDark ? '#223A54' : '#D1DCE8',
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
  const { isDark } = useTheme();
  if (!message) return null;
  const fg = type === 'success'
    ? (isDark ? '#36C98F' : '#16865D')
    : type === 'warning'
      ? (isDark ? '#FFC45C' : '#A96508')
      : (isDark ? '#FF7070' : '#C93636');
  const bg = type === 'success'
    ? (isDark ? 'rgba(54,201,143,0.14)' : 'rgba(22,134,93,0.12)')
    : type === 'warning'
      ? (isDark ? 'rgba(255,196,92,0.14)' : 'rgba(169,101,8,0.12)')
      : (isDark ? 'rgba(255,112,112,0.14)' : 'rgba(201,54,54,0.12)');
  return (
    <View style={[styles.alert, { backgroundColor: bg, borderColor: fg + '55' }]}>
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
      <Text style={[styles.emptyTitle, { color: isDark ? '#F8FAFC' : '#102A43' }]}>{title}</Text>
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
        backgroundColor: isDark ? '#1B3047' : '#f1f5f9',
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
                backgroundColor: isSel ? (isDark ? '#27C7B5' : '#007F73') : (isDark ? 'transparent' : '#ffffff'),
                borderWidth: isSel ? 0 : (isDark ? 0 : 1),
                borderColor: isDark ? 'transparent' : '#D1DCE8',
              }
            ]}
          >
            {opt.icon && <Text style={{ fontSize: 13, marginRight: 4 }}>{opt.icon}</Text>}
            <Text style={[
              styles.togglePillText,
              { color: isDark ? '#CBD5E1' : '#486581' },
              isSel && { color: isDark ? '#0B1623' : '#FFFFFF', fontWeight: '800' }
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
  btnPrimary:     { backgroundColor: '#007F73' },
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
    gap: 6,
    minHeight: 46,
    marginBottom: spacing.sm,
  },
  togglePill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: radius.md,
  },
  togglePillActive: { backgroundColor: colors.accent },
  togglePillText:   { color: colors.text2, fontSize: 13, fontWeight: '600' },
  togglePillTextActive: { color: '#000', fontWeight: '700' },
});
