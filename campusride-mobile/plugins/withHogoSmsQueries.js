const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withMainApplication, withDangerousMod } = require('@expo/config-plugins');

const BLOCKED_APPS = [
  'whatsapp',
  'zoom',
  'truecaller',
  'telegram',
  'viber',
  'skype',
  'teams',
  'meet',
  'discord',
  'signal',
  'facebook',
  'instagram',
  'snapchat',
  'botim',
];

const MODULE_KT = `package com.campusride.app

import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Telephony
import android.telecom.TelecomManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class HogoDirectIntentModule(private val reactCtx: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactCtx) {

  override fun getName(): String = "HogoDirectIntent"

  private fun isBlockedPackage(pkg: String?): Boolean {
    if (pkg.isNullOrBlank()) return true
    val lower = pkg.lowercase()
    return listOf(${BLOCKED_APPS.map((s) => `"${s}"`).join(', ')}).any { lower.contains(it) }
  }

  private fun pickBestSystemPackage(intent: Intent, preferred: List<String>, defaultPkg: String?): String? {
    val pm = reactCtx.packageManager
    val resolved = try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(0L))
      } else {
        @Suppress("DEPRECATION")
        pm.queryIntentActivities(intent, 0)
      }
    } catch (_: Exception) {
      emptyList()
    }

    val allowed = resolved.mapNotNull { it.activityInfo?.packageName }.distinct().filter { !isBlockedPackage(it) }

    if (!defaultPkg.isNullOrBlank() && !isBlockedPackage(defaultPkg) && (allowed.isEmpty() || allowed.contains(defaultPkg))) {
      return defaultPkg
    }

    for (pref in preferred) {
      if (allowed.contains(pref)) return pref
    }

    for (pkg in allowed) {
      val isSystem = try {
        val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          pm.getApplicationInfo(pkg, PackageManager.ApplicationInfoFlags.of(0L))
        } else {
          @Suppress("DEPRECATION")
          pm.getApplicationInfo(pkg, 0)
        }
        (info.flags and ApplicationInfo.FLAG_SYSTEM) != 0 || (info.flags and ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0
      } catch (_: Exception) {
        false
      }
      if (isSystem) return pkg
    }

    return allowed.firstOrNull()
  }

  @ReactMethod
  fun dialNumberDirect(phone: String, promise: Promise) {
    try {
      val cleanPhone = phone.replace(Regex("[^\\\\d+*#]"), "").ifEmpty { "112" }
      val intent = Intent(Intent.ACTION_DIAL, Uri.parse("tel:$cleanPhone")).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      val telecom = reactCtx.getSystemService(android.content.Context.TELECOM_SERVICE) as? TelecomManager
      val defaultDialer = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) telecom?.defaultDialerPackage else null
      } catch (_: Exception) {
        null
      }

      val targetPkg = pickBestSystemPackage(
        intent,
        listOf(
          "com.google.android.dialer",
          "com.samsung.android.dialer",
          "com.android.dialer",
          "com.android.phone",
          "com.oneplus.dialer",
          "com.coloros.dialer",
          "com.miui.contacts",
          "com.android.contacts"
        ),
        defaultDialer
      )
      if (!targetPkg.isNullOrBlank()) {
        intent.setPackage(targetPkg)
      }
      reactCtx.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("DIAL_DIRECT_ERR", e.message, e)
    }
  }

  @ReactMethod
  fun sendSmsDirect(recipientsCsv: String, body: String, promise: Promise) {
    try {
      val cleanRecipients = recipientsCsv.split(';', ',')
        .map { it.replace(Regex("[^\\\\d+]"), "").trim() }
        .filter { it.isNotEmpty() }
        .joinToString(";")

      val uri = Uri.parse(if (cleanRecipients.isNotEmpty()) "smsto:$cleanRecipients" else "smsto:")
      val intent = Intent(Intent.ACTION_SENDTO, uri).apply {
        putExtra("sms_body", body)
        putExtra(Intent.EXTRA_TEXT, body)
        putExtra("exit_on_sent", true)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }

      val defaultSmsPkg = try {
        Telephony.Sms.getDefaultSmsPackage(reactCtx)
      } catch (_: Exception) {
        null
      }

      val targetPkg = pickBestSystemPackage(
        intent,
        listOf(
          "com.google.android.apps.messaging",
          "com.samsung.android.messaging",
          "com.android.mms",
          "com.oneplus.mms",
          "com.sonyericsson.conversations"
        ),
        defaultSmsPkg
      )
      if (!targetPkg.isNullOrBlank()) {
        intent.setPackage(targetPkg)
      }
      reactCtx.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("SMS_DIRECT_ERR", e.message, e)
    }
  }
}
`;

const PACKAGE_KT = `package com.campusride.app

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class HogoDirectIntentPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(HogoDirectIntentModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;

/**
 * Ensures AndroidManifest declares SMS/DIAL queries, generates HogoDirectIntent native module
 * targeting ONLY system Phone/Dialer & default SMS Messages app (never WhatsApp/Zoom/Truecaller),
 * and registers HogoDirectIntentPackage in MainApplication.kt.
 */
module.exports = function withHogoSmsQueries(config) {
  config = withAndroidManifest(config, (mod) => {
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

  config = withDangerousMod(config, [
    'android',
    async (mod) => {
      const pkgDir = path.join(
        mod.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        'com',
        'campusride',
        'app'
      );
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(pkgDir, 'HogoDirectIntentModule.kt'), MODULE_KT, 'utf8');
      fs.writeFileSync(path.join(pkgDir, 'HogoDirectIntentPackage.kt'), PACKAGE_KT, 'utf8');
      return mod;
    },
  ]);

  config = withMainApplication(config, (mod) => {
    let src = mod.modResults.contents;
    if (!src.includes('HogoDirectIntentPackage()')) {
      if (src.includes('// add(MyReactNativePackage())')) {
        src = src.replace(
          '// add(MyReactNativePackage())',
          '// add(MyReactNativePackage())\n              add(HogoDirectIntentPackage())'
        );
      } else {
        src = src.replace(
          /PackageList\(this\)\.packages\.apply\s*\{/,
          'PackageList(this).packages.apply {\n              add(HogoDirectIntentPackage())'
        );
      }
      mod.modResults.contents = src;
    }
    return mod;
  });

  return config;
};
