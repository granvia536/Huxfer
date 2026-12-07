# Huxfer Android build

GitHub Actions builds a debug APK with the complete web interface bundled inside the Android app. The installed app does not load a hosted website and does not need an internet connection to open, view the ledger, edit accounts and transactions, calculate forecasts, manage categories and rules, or use local backups.

## Local data

Huxfer stores accounts, categories, rules, statements, and transactions in IndexedDB with local-storage fallback on the device. No Google Sign-In or Firebase database is required. Use the **Backup** button to export or restore a JSON backup when moving to another phone.

## Features that still need a server

The current PDF statement extraction pipeline and the Gemini-powered deep savings audit/re-categorization endpoints run on the Huxfer server. They are not bundled into the APK, so importing/analyzing PDFs and AI-powered actions require an internet connection and a separately deployed Huxfer processing server. All previously imported data and the app's local editing, reports, forecasts, and backups remain available offline.

## Build

1. Open GitHub → Actions → **Build Huxfer Android APK**.
2. Select **Run workflow**.
3. Wait for the workflow to finish successfully.
4. Open the completed run and download the **Huxfer-Android-APK** artifact.
