import type { CapacitorConfig } from '@capacitor/cli';

const appUrl = process.env.HUXFER_APP_URL?.trim();

const config: CapacitorConfig = {
  appId: 'com.granvia536.huxfer',
  appName: 'Huxfer',
  webDir: 'dist',
  server: appUrl
    ? {
        url: appUrl,
        cleartext: false,
        androidScheme: 'https',
      }
    : undefined,
};

export default config;
