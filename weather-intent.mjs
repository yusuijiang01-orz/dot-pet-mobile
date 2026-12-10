const weatherWords = /天气|气温|温度|下雨|降雨|预报/u;
const locationQuestion = /城市|地点|身处|位于|哪里|哪儿|告诉我/u;

function isLocationLikeReply(value) {
  const text = String(value || "").trim();
  if (!text || text.length > 48 || /[?？]|怎么|如何|为什么|什么|用途|使用|介绍|解释|帮我|请问|牙线|你好|谢谢|好的?|嗯+/u.test(text)) return false;
  const place = text
    .replace(/^(?:我(?:现在|目前|当前)?在|我位于|我身处|我人在|身处|位于|地点是|城市是)/u, "")
    .replace(/[\s，,。！？!、·.-]+/gu, "");
  return place.length >= 2 && place.length <= 32 && /^[\p{Script=Han}\p{Script=Latin}\p{N}]+$/u.test(place);
}

export function shouldResumeWeatherForLocation(messages, lastUserIndex) {
  if (!Array.isArray(messages) || lastUserIndex < 1 || lastUserIndex >= messages.length) return false;
  const previous = messages.slice(Math.max(0, lastUserIndex - 6), lastUserIndex);
  if (!previous.some(item => item.role === "user" && weatherWords.test(String(item.content || "")))) return false;
  const lastAssistant = previous.findLast(item => item.role === "assistant");
  if (!lastAssistant || !weatherWords.test(String(lastAssistant.content || "")) || !locationQuestion.test(String(lastAssistant.content || ""))) return false;
  return isLocationLikeReply(messages[lastUserIndex]?.content);
}
