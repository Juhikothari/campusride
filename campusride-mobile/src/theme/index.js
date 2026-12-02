// Design tokens — Hogo Brand Palette (#12345A, #00a896, #ffffff, #F4F7FA)
export const darkColors = {
  bg:         '#091B2E',
  bg2:        '#0D243D',
  surface:    '#12345A',
  surface2:   '#173F6B',
  surface3:   '#1E4C7D',
  border:     '#214E7A',
  border2:    '#2F6294',

  accent:     '#00a896',
  accentDim:  'rgba(0,168,150,0.16)',
  accentGlow: 'rgba(0,168,150,0.30)',
  accent2:    '#00C4AF',
  primary:    '#12345A',
  green:      '#00a896',
  greenDim:   'rgba(0,168,150,0.14)',
  blue:       '#38BDF8',
  red:        '#EF4444',
  redDim:     'rgba(239,68,68,0.14)',
  pink:       '#EC4899',

  text:       '#ffffff',
  text2:      '#C5D4E4',
  text3:      '#7E98B3',
};

export const lightColors = {
  bg:         '#F4F7FA',
  bg2:        '#E9EFF6',
  surface:    '#ffffff',
  surface2:   '#F4F7FA',
  surface3:   '#E2EAF2',
  border:     '#D1DCE8',
  border2:    '#A8BACD',

  accent:     '#00a896',
  accentDim:  'rgba(0,168,150,0.12)',
  accentGlow: 'rgba(0,168,150,0.25)',
  accent2:    '#12345A',
  primary:    '#12345A',
  green:      '#00a896',
  greenDim:   'rgba(0,168,150,0.12)',
  blue:       '#12345A',
  red:        '#DC2626',
  redDim:     'rgba(220,38,38,0.12)',
  pink:       '#DB2777',

  text:       '#12345A',
  text2:      '#435D7A',
  text3:      '#6E849E',
};

export const colors = { ...darkColors };

export const radius = {
  sm:   8,
  md:   10,
  lg:   16,
  xl:   22,
  xxl:  28,
  full: 999,
};

export const spacing = {
  xs:  4,
  sm:  8,
  md:  16,
  lg:  24,
  xl:  32,
  xxl: 48,
};

export const typography = {
  display: {
    fontFamily: 'System',
    fontWeight: '800',
  },
  heading: {
    fontFamily: 'System',
    fontWeight: '700',
  },
  body: {
    fontFamily: 'System',
    fontWeight: '400',
  },
};

// Common shared styles
export const commonStyles = {
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
  },
  input: {
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    color: colors.text,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
  },
  btn: {
    borderRadius: radius.md,
    paddingVertical: 13,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPrimary: {
    backgroundColor: '#00a896',
  },
  btnPrimaryText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 15,
  },
  btnOutline: {
    backgroundColor: 'transparent',
    borderWidth: 1.5,
    borderColor: colors.border2,
  },
  btnOutlineText: {
    color: colors.text,
    fontWeight: '600',
    fontSize: 15,
  },
  label: {
    color: colors.text2,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  sectionTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
    marginBottom: spacing.md,
  },
  muted: {
    color: colors.text2,
    fontSize: 13,
  },
  errorText: {
    color: colors.red,
    fontSize: 13,
    marginTop: 4,
  },
};

// Safe fallback theme hooks to prevent Hermes "Property 'useTheme' doesn't exist" crashes
export const useTheme = () => ({
  theme: 'dark',
  isDark: true,
  colors: darkColors,
  toggleTheme: () => {},
  setTheme: () => {},
});

export const ThemeProvider = ({ children }) => children;
