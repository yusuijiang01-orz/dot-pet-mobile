import assert from "node:assert/strict";
import { shouldResumeWeatherForLocation } from "../weather-intent.mjs";

const prompt = "今天天气怎么样？";
const askedCity = "要查询天气的话，请告诉我你所在的城市或区县名称。";
const history = [
  { role: "user", content: prompt },
  { role: "assistant", content: askedCity }
];

assert.equal(shouldResumeWeatherForLocation([...history, { role: "user", content: "深圳龙岗" }], 2), true);
assert.equal(shouldResumeWeatherForLocation([...history, { role: "user", content: "我现在在深圳龙岗。" }], 2), true);
assert.equal(shouldResumeWeatherForLocation([...history, { role: "user", content: "牙线怎么用？" }], 2), false);
assert.equal(shouldResumeWeatherForLocation([...history, { role: "user", content: "?????" }], 2), false);
assert.equal(shouldResumeWeatherForLocation([...history, { role: "user", content: "谢谢" }], 2), false);
assert.equal(shouldResumeWeatherForLocation([
  ...history,
  { role: "assistant", content: "牙线可以帮助清洁牙缝。" },
  { role: "user", content: "深圳" }
], 3), false);

console.log("PASS: only a place-like reply immediately after a weather location request resumes weather lookup");
