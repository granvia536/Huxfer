# Huxfer Android build

GitHub Actions builds a debug APK from this repository.

## Optional GitHub Actions secret

- `HUXFER_APP_URL`: the public HTTPS URL of the deployed Huxfer server (defaults to the shared Huxfer server URL if not set). The Android app loads this hosted instance for PDF parsing while keeping all your ledger data stored locally on your device.

## Data & Monthly Backups

Huxfer stores all accounts, categories, rules, statements, and transactions locally on your device without requiring Google Sign-In or a Firebase database. Use the **Backup** button in the app to toggle automatic monthly `.json` backup downloads or save/restore backups when moving to a new phone.

## Build

Open GitHub → Actions → **Build Huxfer Android APK** → Run workflow. Download the `Huxfer-Android-APK` artifact from the completed run.
