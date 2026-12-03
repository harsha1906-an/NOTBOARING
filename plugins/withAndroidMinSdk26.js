const { withGradleProperties } = require('expo/config-plugins');

/**
 * Sets android.minSdkVersion=26 so react-native-vision-camera and GPU preview native modules
 * compile against Android API 26+ AHardwareBuffer / NDK symbols cleanly across prebuild --clean.
 */
module.exports = function withAndroidMinSdk26(config) {
  return withGradleProperties(config, (mod) => {
    const existing = mod.modResults.find(
      (item) => item.type === 'property' && item.key === 'android.minSdkVersion',
    );
    if (existing) {
      existing.value = '26';
    } else {
      mod.modResults.push({
        type: 'property',
        key: 'android.minSdkVersion',
        value: '26',
      });
    }
    return mod;
  });
};
