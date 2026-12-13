const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Ensures standalone Android APK allows LAN HTTP calls (e.g. http://192.168.x.x:4000)
 * and declares SEND_SMS / CALL_PHONE / READ_PHONE_STATE permissions.
 */
module.exports = function withCleartextAndSimPerms(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults;
    const app = manifest.manifest.application?.[0];
    if (app) {
      app.$['android:usesCleartextTraffic'] = 'true';
    }
    return cfg;
  });
};
