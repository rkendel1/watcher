#!/usr/bin/env node
/**
 * Build the Fire TV (Android TV) app.
 *
 *   node scripts/build-firetv.mjs [--instance https://watchwell.example.com] [--release] [--compile]
 *
 * 1. `feltkit build android` generates the Expo project in .feltkit/native, installs its pinned dependencies,
 *    typechecks native/App.tsx and compiles the JavaScript to Hermes.
 * 2. FeltKit has no setting for TV declarations, so this adds native/plugins/with-fire-tv.js (and the launcher banner)
 *    to the generated project's app.json, landscape orientation included.
 * 3. `expo prebuild` writes the Android project; the script then reads the generated AndroidManifest.xml and fails
 *    unless every TV declaration is in it.
 * 4. With --compile: Gradle builds the APK (needs the Android SDK: ANDROID_HOME, and a JDK 17+). Debug loads
 *    JavaScript from Metro; --release embeds it and needs an https --instance. Signed with the debug key: fine for ADB
 *    sideloading onto your own Fire TV, not for the Amazon Appstore.
 *
 * FeltKit regenerates .feltkit/native on every `feltkit build`, so always build the TV app through this script.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const project = join(root, ".feltkit", "native");
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const instanceAt = args.indexOf("--instance");
const instance = instanceAt >= 0 ? args[instanceAt + 1] : undefined;
const release = has("--release");
const compile = has("--compile");

function run(cmd, cmdArgs, cwd, env = {}) {
  console.log(`\n$ ${cmd} ${cmdArgs.join(" ")}`);
  execFileSync(cmd, cmdArgs, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
}

// 1. Generate, install, typecheck, bundle.
run("npx", ["feltkit", "build", "android", ...(instance ? ["--instance", instance] : []), ...(release ? ["--release"] : [])], root);

// 2. TV declarations.
mkdirSync(join(project, "plugins"), { recursive: true });
mkdirSync(join(project, "tv"), { recursive: true });
copyFileSync(join(root, "native", "plugins", "with-fire-tv.js"), join(project, "plugins", "with-fire-tv.js"));
copyFileSync(join(root, "native", "assets", "tv-banner.png"), join(project, "tv", "tv-banner.png"));
copyFileSync(join(root, "native", "assets", "tv-banner-xhdpi.png"), join(project, "tv", "tv-banner-xhdpi.png"));
const appJsonPath = join(project, "app.json");
const appJson = JSON.parse(readFileSync(appJsonPath, "utf8"));
appJson.expo.orientation = "landscape";
appJson.expo.plugins = [...(appJson.expo.plugins ?? []).filter((p) => p !== "./plugins/with-fire-tv.js"), "./plugins/with-fire-tv.js"];
writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2) + "\n");
console.log("\n✓ added the Fire TV plugin and banner to .feltkit/native/app.json");

// 3. Android project, then check the manifest it produced.
run("npx", ["expo", "prebuild", "--platform", "android", "--clean", "--no-install"], project, { CI: "1", EXPO_NO_GIT_STATUS: "1" });
const manifestPath = join(project, "android", "app", "src", "main", "AndroidManifest.xml");
const manifest = readFileSync(manifestPath, "utf8");
const required = [
  ["leanback launcher category", /android\.intent\.category\.LEANBACK_LAUNCHER/],
  ["leanback feature (not required)", /<uses-feature android:name="android\.software\.leanback" android:required="false"\s*\/>/],
  ["touchscreen not required", /<uses-feature android:name="android\.hardware\.touchscreen" android:required="false"\s*\/>/],
  ["TV banner", /android:banner="@drawable\/tv_banner"/],
  ["landscape", /android:screenOrientation="landscape"/],
];
const missing = required.filter(([, re]) => !re.test(manifest)).map(([name]) => name);
for (const d of ["drawable", "drawable-xhdpi"]) {
  if (!existsSync(join(project, "android", "app", "src", "main", "res", d, "tv_banner.png"))) missing.push(`banner in res/${d}`);
}
if (missing.length) {
  console.error(`\n✗ The generated manifest lacks: ${missing.join(", ")}\n  ${manifestPath}`);
  process.exit(1);
}
console.log(`\n✓ AndroidManifest.xml declares a TV app: ${required.map(([n]) => n).join(", ")}; banner in res/drawable and res/drawable-xhdpi`);

if (!compile) {
  console.log("\nNot compiled (pass --compile with the Android SDK installed to build the APK).");
  process.exit(0);
}

// 4. APK.
if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT) {
  console.error("\n✗ ANDROID_HOME is not set: install the Android SDK (platform 35+, build-tools, NDK as Gradle asks) and set it.");
  process.exit(1);
}
const task = release ? "assembleRelease" : "assembleDebug";
run("./gradlew", [task, "--no-daemon"], join(project, "android"));
const apk = join(project, "android", "app", "build", "outputs", "apk", release ? "release" : "debug", `app-${release ? "release" : "debug"}.apk`);
console.log(`\n✓ ${apk}`);
console.log(`
Install on a Fire TV (Settings → My Fire TV → Developer options: ADB debugging on; About → Network for its address):
  adb connect <fire-tv-ip>:5555
  adb install -r "${apk}"
${release ? "" : "  adb reverse tcp:8081 tcp:8081   # Metro, for a debug build\n  adb reverse tcp:3000 tcp:3000   # feltkit dev, if the app talks to localhost\n"}  adb shell monkey -p ${appJson.expo.android.package} -c android.intent.category.LEANBACK_LAUNCHER 1`);
