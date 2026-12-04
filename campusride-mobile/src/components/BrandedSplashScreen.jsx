import React, { useEffect, useRef } from 'react';
import { View, Text, Image, Animated, Easing, StyleSheet } from 'react-native';

const HOGO_LOGO = require('../../assets/hogo-logo.png');

export default function BrandedSplashScreen({ fadingOut = false }) {
  const logoScale = useRef(new Animated.Value(0.84)).current;
  const logoOpacity = useRef(new Animated.Value(0)).current;
  const textOpacity = useRef(new Animated.Value(0)).current;
  const barWidth = useRef(new Animated.Value(0)).current;
  const containerOpacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    Animated.sequence([
      Animated.parallel([
        Animated.spring(logoScale, {
          toValue: 1,
          friction: 6,
          tension: 60,
          useNativeDriver: true,
        }),
        Animated.timing(logoOpacity, {
          toValue: 1,
          duration: 380,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]),
      Animated.timing(textOpacity, {
        toValue: 1,
        duration: 260,
        useNativeDriver: true,
      }),
    ]).start();

    Animated.timing(barWidth, {
      toValue: 1,
      duration: 1100,
      easing: Easing.inOut(Easing.ease),
      useNativeDriver: false,
    }).start();
  }, [logoScale, logoOpacity, textOpacity, barWidth]);

  useEffect(() => {
    if (fadingOut) {
      Animated.timing(containerOpacity, {
        toValue: 0,
        duration: 240,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }).start();
    }
  }, [fadingOut, containerOpacity]);

  const progressWidth = barWidth.interpolate({
    inputRange: [0, 1],
    outputRange: ['12%', '100%'],
  });

  return (
    <Animated.View
      style={[styles.container, { opacity: containerOpacity }]}
      pointerEvents={fadingOut ? 'none' : 'auto'}
    >
      <View style={styles.glowOuter}>
        <Animated.View
          style={[
            styles.logoBadge,
            {
              opacity: logoOpacity,
              transform: [{ scale: logoScale }],
            },
          ]}
        >
          <Image
            source={HOGO_LOGO}
            style={styles.logo}
            resizeMode="contain"
          />
        </Animated.View>
      </View>

      <Animated.View style={[styles.textWrap, { opacity: textOpacity }]}>
        <Text style={styles.brand}>HOGO</Text>
        <Text style={styles.tagline}>Campus Rideshare & Safety</Text>
      </Animated.View>

      <View style={styles.progressTrack}>
        <Animated.View style={[styles.progressFill, { width: progressWidth }]} />
      </View>

      <Text style={styles.footer}>Verified Students • Live Tracking • SOS Protected</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 9999,
    backgroundColor: '#0B1623',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  glowOuter: {
    width: 148,
    height: 148,
    borderRadius: 74,
    backgroundColor: 'rgba(39, 199, 181, 0.12)',
    borderWidth: 1.5,
    borderColor: 'rgba(39, 199, 181, 0.32)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
  },
  logoBadge: {
    width: 112,
    height: 112,
    borderRadius: 28,
    backgroundColor: '#FFFFFF',
    borderWidth: 2.5,
    borderColor: '#007F73',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    shadowColor: '#27C7B5',
    shadowOpacity: 0.35,
    shadowRadius: 18,
    elevation: 10,
  },
  logo: {
    width: 94,
    height: 94,
  },
  textWrap: {
    alignItems: 'center',
    marginBottom: 30,
  },
  brand: {
    color: '#F8FAFC',
    fontSize: 34,
    fontWeight: '900',
    letterSpacing: 4,
  },
  tagline: {
    color: '#27C7B5',
    fontSize: 13.5,
    fontWeight: '700',
    letterSpacing: 0.6,
    marginTop: 6,
  },
  progressTrack: {
    width: 150,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#1D3349',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: '#27C7B5',
  },
  footer: {
    position: 'absolute',
    bottom: 42,
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
});
