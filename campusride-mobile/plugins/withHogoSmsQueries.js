const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Ensure AndroidManifest.xml declares SMS/SMSTO intent queries so
 * Linking.canOpenURL / Linking.openURL('smsto:...') works reliably on Android 11+.
 */
module.exports = function withHogoSmsQueries(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    if (!Array.isArray(manifest.queries)) {
      manifest.queries = [{}];
    }
    if (!manifest.queries[0]) manifest.queries[0] = {};
    const q = manifest.queries[0];
    if (!Array.isArray(q.intent)) {
      q.intent = [];
    }

    const existingSchemes = new Set(
      q.intent
        .flatMap((it) => it?.data || [])
        .map((d) => d?.$?.['android:scheme'])
        .filter(Boolean)
    );

    for (const scheme of ['smsto', 'sms', 'tel']) {
      if (!existingSchemes.has(scheme)) {
        q.intent.push({
          action: [{ $: { 'android:name': 'android.intent.action.SENDTO' } }],
          data: [{ $: { 'android:scheme': scheme } }],
        });
        if (scheme === 'tel') {
          q.intent.push({
            action: [{ $: { 'android:name': 'android.intent.action.DIAL' } }],
            data: [{ $: { 'android:scheme': 'tel' } }],
          });
        }
      }
    }
    return mod;
  });
};
