import assert from "node:assert/strict";
import { matchInstalledApp } from "../installed-app-matcher.mjs";

const apps = [
  { name: "Adobe Photoshop 2026", appId: "Adobe.Photoshop", launchType: "exe", targetPath: "C:\\Apps\\Photoshop.exe" },
  { name: "Google Chrome", appId: "Google.Chrome", launchType: "aumid" },
  { name: "Chrome Beta", appId: "Google.ChromeBeta", launchType: "aumid" }
];

assert.deepEqual(matchInstalledApp(apps, "Photoshop", "请帮我打开 Photoshop"), { name: "Adobe Photoshop 2026", appId: "Adobe.Photoshop", launchType: "exe", targetPath: "C:\\Apps\\Photoshop.exe" });
assert.throws(() => matchInstalledApp(apps, "Chrome", "请打开 Chrome"), /匹配到多个应用/);
assert.throws(() => matchInstalledApp(apps, "Photoshop", "打开计算器"), /明确提到/);
assert.throws(() => matchInstalledApp(apps, "Unknown", "请打开 Unknown"), /没有找到/);

console.log("Installed app matcher smoke passed: unique match, ambiguity, user intent binding, and missing app.");
