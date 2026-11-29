import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.vsmfinance.loandesk',
  appName: 'VSM Finance',
  webDir: 'dist',
  // Serve the bundle from https://localhost so WebCrypto (secure context) works
  // and cookies/storage are scoped to a stable origin.
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
    // Tighten the WebView: the app never needs to navigate elsewhere.
    appendUserAgent: 'VSMFinance',
  },
  plugins: {
    CapacitorHttp: { enabled: false },
  },
};

export default config;
