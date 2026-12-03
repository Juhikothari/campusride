// Design tokens — Hogo Official Orange & Slate Dark & Light Palette
export const darkColors = {
  bg:         '#171D25',
  bg2:        '#1C242E',
  surface:    '#242D38',
  surface2:   '#2B3644',
  surface3:   '#33404F',
  border:     '#394552',
  border2:    '#485666',

  accent:     '#FF8A32',
  accentDim:  'rgba(255,138,50,0.16)',
  accentGlow: 'rgba(255,138,50,0.30)',
  accent2:    '#FF8A32',
  primary:    '#FF8A32',
  btnText:    '#FFFFFF',
  green:      '#36C98F',
  greenDim:   'rgba(54,201,143,0.16)',
  fare:       '#FFC45C',
  fareDim:    'rgba(255,196,92,0.16)',
  blue:       '#38BDF8',
  red:        '#FF7070',
  redDim:     'rgba(255,112,112,0.16)',
  pink:       '#EC4899',

  text:       '#F5F5F5',
  text2:      '#AAB4C0',
  text3:      '#7C8896',
};

export const lightColors = {
  bg:         '#F7F8FA',
  bg2:        '#ECEFF3',
  surface:    '#FFFFFF',
  surface2:   '#F7F8FA',
  surface3:   '#ECEFF3',
  border:     '#E5E7EB',
  border2:    '#CBD2DB',

  accent:     '#FF8A32',
  accentDim:  'rgba(255,138,50,0.14)',
  accentGlow: 'rgba(255,138,50,0.28)',
  accent2:    '#202B38',
  primary:    '#FF8A32',
  btnText:    '#FFFFFF',
  green:      '#16A36A',
  greenDim:   'rgba(22,163,106,0.12)',
  fare:       '#FFB020',
  fareDim:    'rgba(255,176,32,0.14)',
  blue:       '#202B38',
  red:        '#DC4545',
  redDim:     'rgba(220,69,69,0.12)',
  pink:       '#DB2777',

  text:       '#202B38',
  text2:      '#64748B',
  text3:      '#7E8D9F',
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
    backgroundColor: '#FF8A32',
  },
  btnPrimaryText: {
    color: '#FFFFFF',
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
