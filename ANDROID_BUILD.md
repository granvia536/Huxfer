# Huxfer Android build

GitHub Actions builds a debug APK from this repository.

## Required GitHub Actions secret

- `HUXFER_APP_URL`: the public HTTPS URL of the deployed Huxfer server. The Android app loads this hosted Huxfer instance so its PDF processing and API routes continue to run on the server.

## Firebase Android sign-in

The Android package ID is `com.granvia536.huxfer`.

1. In Firebase Console, add an Android app with that exact package ID.
2. Run the GitHub Actions workflow once. It prints the debug signing certificate SHA-1.
3. Add that SHA-1 to the Android app in Firebase Project Settings.
4. Download the updated `google-services.json`.
5. Convert the file to Base64 and add it as the GitHub Actions secret `FIREBASE_ANDROID_JSON_BASE64`.
6. Run the workflow again. Native Google sign-in will then use the Android Firebase configuration.

The Firebase web app configuration remains in `firebase-applet-config.json`. Never commit service-account private keys or other server credentials.

## Build

Open GitHub → Actions → **Build Huxfer Android APK** → Run workflow. Download the `Huxfer-Android-APK` artifact from the completed run.
