/**
 * Expo config plugin: make the Android app a television app that Amazon Fire TV (Fire OS) and Android TV launchers list.
 *
 * FeltKit's generated Expo project (.feltkit/native/app.json) has no setting for this, so scripts/build-firetv.mjs
 * copies this file into the generated project and adds it to app.json's plugins before `expo prebuild`.
 *
 * What it declares, and why:
 *  - <category android.intent.category.LEANBACK_LAUNCHER> on the main activity: the TV launcher lists the app (Fire TV
 *    shows sideloaded apps under "Your Apps" only with it).
 *  - <uses-feature android.software.leanback required=false>: a TV app; false so the same APK still installs on a
 *    phone or tablet for testing.
 *  - <uses-feature android.hardware.touchscreen required=false>: a TV has no touchscreen; without this, stores (and
 *    Amazon's Appstore) treat the app as touch-only and hide it on TV.
 *  - android:banner on <application>: the 320x180 launcher tile (res/drawable and drawable-xhdpi), required on TV.
 *  - screenOrientation landscape on the main activity.
 * Plain CommonJS with no dependencies beyond what `expo` itself provides, so it runs inside the generated project.
 */
const fs = require("fs");
const path = require("path");
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

const BANNER = "tv_banner";

function addFeature(manifest, name) {
  manifest["uses-feature"] = manifest["uses-feature"] ?? [];
  const existing = manifest["uses-feature"].find((f) => f.$["android:name"] === name);
  if (existing) existing.$["android:required"] = "false";
  else manifest["uses-feature"].push({ $: { "android:name": name, "android:required": "false" } });
}

function mainActivity(app) {
  const acts = app.activity ?? [];
  return (
    acts.find((a) => (a["intent-filter"] ?? []).some((f) => (f.action ?? []).some((x) => x.$["android:name"] === "android.intent.action.MAIN"))) ?? acts[0]
  );
}

function withTvManifest(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    addFeature(manifest, "android.software.leanback");
    addFeature(manifest, "android.hardware.touchscreen");
    const app = manifest.application[0];
    app.$["android:banner"] = `@drawable/${BANNER}`;
    const act = mainActivity(app);
    if (!act) throw new Error("with-fire-tv: no main activity in AndroidManifest.xml");
    act.$["android:screenOrientation"] = "landscape";
    const main = act["intent-filter"].find((f) => (f.action ?? []).some((x) => x.$["android:name"] === "android.intent.action.MAIN"));
    main.category = main.category ?? [];
    if (!main.category.some((c) => c.$["android:name"] === "android.intent.category.LEANBACK_LAUNCHER")) {
      main.category.push({ $: { "android:name": "android.intent.category.LEANBACK_LAUNCHER" } });
    }
    return cfg;
  });
}

function withTvBanner(config, { banner, bannerXhdpi }) {
  return withDangerousMod(config, [
    "android",
    async (cfg) => {
      const res = path.join(cfg.modRequest.platformProjectRoot, "app", "src", "main", "res");
      for (const [dir, file] of [["drawable", banner], ["drawable-xhdpi", bannerXhdpi]]) {
        fs.mkdirSync(path.join(res, dir), { recursive: true });
        fs.copyFileSync(path.resolve(cfg.modRequest.projectRoot, file), path.join(res, dir, `${BANNER}.png`));
      }
      return cfg;
    },
  ]);
}

module.exports = function withFireTv(config, props = {}) {
  const opts = { banner: "./tv/tv-banner.png", bannerXhdpi: "./tv/tv-banner-xhdpi.png", ...props };
  return withTvBanner(withTvManifest(config), opts);
};
