import fs from 'node:fs';
import path from 'node:path';

let raw = (process.env.FIREBASE_ANDROID_JSON_BASE64 || '')
  .replace(/^\uFEFF/, '')
  .trim();

if (!raw) {
  console.log(
    '::warning::FIREBASE_ANDROID_JSON_BASE64 is not set. The APK will build, but native Google sign-in will not work until Firebase Android is registered and this secret is added.'
  );
  process.exit(0);
}

if (
  (raw.startsWith('"') && raw.endsWith('"')) ||
  (raw.startsWith("'") && raw.endsWith("'"))
) {
  raw = raw.slice(1, -1).trim();
}

function tryParseFirebaseJson(text) {
  if (!text) return null;
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\u0000/g, '').trim();
  if (!cleaned.startsWith('{')) return null;
  try {
    const obj = JSON.parse(cleaned);
    if (obj && typeof obj === 'object' && obj.project_info && Array.isArray(obj.client)) {
      return obj;
    }
  } catch {
    // ignore
  }
  return null;
}

let parsed = tryParseFirebaseJson(raw);

if (!parsed) {
  const stripped = raw
    .replace(/-----BEGIN [^-]+-----/gi, '')
    .replace(/-----END [^-]+-----/gi, '')
    .replace(/^data:[^,]+;base64,/i, '')
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const padded = stripped.padEnd(Math.ceil(stripped.length / 4) * 4, '=');
  const buf = Buffer.from(padded, 'base64');
  parsed =
    tryParseFirebaseJson(buf.toString('utf8')) ||
    tryParseFirebaseJson(buf.toString('utf16le'));
}

if (!parsed) {
  console.error(
    `::error::FIREBASE_ANDROID_JSON_BASE64 is not valid google-services.json or base64 (input length ${raw.length}). Paste either the raw contents of google-services.json or base64(google-services.json).`
  );
  process.exit(1);
}

const outPath = path.resolve('android', 'app', 'google-services.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(parsed, null, 2));
console.log('Wrote android/app/google-services.json successfully.');
