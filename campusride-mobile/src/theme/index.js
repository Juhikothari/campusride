// Design tokens — Hogo Official Dark & Light Palette
export const darkColors = {
  bg:         '#0B1623',
  bg2:        '#102033',
  surface:    '#142536',
  surface2:   '#1B3047',
  surface3:   '#233D59',
  border:     '#223A54',
  border2:    '#314F70',

  accent:     '#27C7B5',
  accentDim:  'rgba(39,199,181,0.16)',
  accentGlow: 'rgba(39,199,181,0.30)',
  accent2:    '#27C7B5',
  primary:    '#27C7B5',
  btnText:    '#0B1623',
  green:      '#36C98F',
  greenDim:   'rgba(54,201,143,0.15)',
  fare:       '#FFC45C',
  fareDim:    'rgba(255,196,92,0.16)',
  blue:       '#38BDF8',
  red:        '#FF7070',
  redDim:     'rgba(255,112,112,0.16)',
  pink:       '#EC4899',

  text:       '#F8FAFC',
  text2:      '#CBD5E1',
  text3:      '#7D93AC',
};

export const lightColors = {
  bg:         '#F4F7FA',
  bg2:        '#EAEFF5',
  surface:    '#FFFFFF',
  surface2:   '#F4F7FA',
  surface3:   '#E2EAF2',
  border:     '#D1DCE8',
  border2:    '#A8BACD',

  accent:     '#007F73',
  accentDim:  'rgba(0,127,115,0.12)',
  accentGlow: 'rgba(0,127,115,0.25)',
  accent2:    '#102A43',
  primary:    '#007F73',
  btnText:    '#FFFFFF',
  green:      '#16865D',
  greenDim:   'rgba(22,134,93,0.12)',
  fare:       '#A96508',
  fareDim:    'rgba(169,101,8,0.12)',
  blue:       '#102A43',
  red:        '#C93636',
  redDim:     'rgba(201,54,54,0.12)',
  pink:       '#DB2777',

  text:       '#102A43',
  text2:      '#486581',
  text3:      '#627D98',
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
    backgroundColor: '#27C7B5',
  },
  btnPrimaryText: {
    color: '#0B1623',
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
