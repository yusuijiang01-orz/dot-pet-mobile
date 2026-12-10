function normalize(value) {
  return String(value || "").normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export function matchInstalledApp(apps, requestedName, userText) {
  const query = String(requestedName || "").trim();
  const normalizedQuery = normalize(query);
  if (normalizedQuery.length < 2 || query.length > 120) throw new Error("应用名称太短或过长；请先查看已安装应用列表。");
  if (!normalize(userText).includes(normalizedQuery)) throw new Error("只能打开用户本条请求中明确提到的应用。");
  const matches = (Array.isArray(apps) ? apps : []).filter(app => {
    const name = String(app?.name || "").trim();
    return name && normalize(name).includes(normalizedQuery) && String(app?.appId || "").trim();
  });
  const exact = matches.filter(app => normalize(app.name) === normalizedQuery);
  const unique = [...new Map((exact.length ? exact : matches).map(app => [app.appId, app])).values()];
  if (!unique.length) throw new Error(`开始菜单中没有找到与“${query}”匹配的已注册应用。`);
  if (unique.length > 1) throw new Error(`“${query}”匹配到多个应用：${unique.slice(0, 8).map(app => app.name).join("、")}。请说清楚要打开哪一个。`);
  return {
    name: String(unique[0].name).slice(0, 180),
    appId: String(unique[0].appId).slice(0, 512),
    launchType: unique[0].launchType === "exe" ? "exe" : "aumid",
    targetPath: String(unique[0].targetPath || "").slice(0, 1000)
  };
}
