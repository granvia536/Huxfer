import fs from 'node:fs';
import path from 'node:path';

const androidDir = path.resolve('android');
if (!fs.existsSync(androidDir)) {
  throw new Error('Android project was not generated. Run npx cap add android first.');
}

const variablesPath = path.join(androidDir, 'variables.gradle');
if (fs.existsSync(variablesPath)) {
  let variables = fs.readFileSync(variablesPath, 'utf8');
  if (!variables.includes('rgcfaIncludeGoogle')) {
    variables = variables.replace(
      /ext\s*\{/,
      "ext {\n    rgcfaIncludeGoogle = true\n    androidxCredentialsVersion = '1.3.0'\n    androidxCredentialsPlayServicesAuthVersion = '1.3.0'"
    );
    fs.writeFileSync(variablesPath, variables);
  }
}

const rootGradlePath = path.join(androidDir, 'build.gradle');
if (fs.existsSync(rootGradlePath)) {
  let rootGradle = fs.readFileSync(rootGradlePath, 'utf8');
  if (!rootGradle.includes('com.google.gms:google-services')) {
    rootGradle = rootGradle.replace(
      /dependencies\s*\{/,
      "dependencies {\n        classpath 'com.google.gms:google-services:4.4.4'"
    );
    fs.writeFileSync(rootGradlePath, rootGradle);
  }
}

const appGradlePath = path.join(androidDir, 'app', 'build.gradle');
if (fs.existsSync(appGradlePath)) {
  let appGradle = fs.readFileSync(appGradlePath, 'utf8');
  if (
    fs.existsSync(path.join(androidDir, 'app', 'google-services.json')) &&
    !appGradle.includes("com.google.gms.google-services")
  ) {
    appGradle += "\n\n// Firebase Android configuration for native Google sign-in.\napply plugin: 'com.google.gms.google-services'\n";
    fs.writeFileSync(appGradlePath, appGradle);
  }
}

const res = path.join(androidDir, 'app', 'src', 'main', 'res');
const write = (relative, content) => {
  const target = path.join(res, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
};

write('values/ic_launcher_background.xml', `<resources><color name="ic_launcher_background">#07152F</color></resources>\n`);
const fgVector = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp"
    android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="#00000000" android:strokeColor="#FFF1CE"
        android:strokeWidth="4" android:strokeLineCap="round"
        android:pathData="M30,75 L30,30 Q30,25 36,25 L68,25 Q73,25 77,31" />
    <path android:fillColor="#56E8BD" android:pathData="M39,75 L39,62 Q39,59 42,59 L47,59 Q50,59 50,62 L50,75 Z" />
    <path android:fillColor="#28D5AE" android:pathData="M54,75 L54,51 Q54,48 57,48 L62,48 Q65,48 65,51 L65,75 Z" />
    <path android:fillColor="#009E91" android:pathData="M69,75 L69,41 Q69,38 72,38 L77,38 Q80,38 80,41 L80,75 Z" />
    <path android:fillColor="#00000000" android:strokeColor="#FFC83D"
        android:strokeWidth="5" android:strokeLineCap="round"
        android:pathData="M28,79 Q54,76 78,43" />
    <path android:fillColor="#FFC83D" android:pathData="M70,43 L83,36 L81,51 Z" />
</vector>\n`;
write('drawable/ic_launcher_foreground.xml', fgVector);
write('drawable-v24/ic_launcher_foreground.xml', fgVector);
const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>\n`;
write('mipmap-anydpi-v26/ic_launcher.xml', adaptive);
write('mipmap-anydpi-v26/ic_launcher_round.xml', adaptive);

const stringsPath = path.join(res, 'values', 'strings.xml');
if (fs.existsSync(stringsPath)) {
  let strings = fs.readFileSync(stringsPath, 'utf8');
  if (/<string name="app_name">/.test(strings)) {
    strings = strings.replace(/<string name="app_name">[^<]*<\/string>/, '<string name="app_name">Huxfer</string>');
  } else {
    strings = strings.replace('</resources>', '    <string name="app_name">Huxfer</string>\n</resources>');
  }
  fs.writeFileSync(stringsPath, strings);
}

console.log('Huxfer Android resources and Google sign-in Gradle settings prepared.');
