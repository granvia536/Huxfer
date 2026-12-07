import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.granvia536.huxfer',
  appName: 'Huxfer',
  // Bundle the built web app inside the APK. Do not set server.url:
  // server.url makes the installed app depend on a hosted website.
  webDir: 'dist',
};

export default config;
