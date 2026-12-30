export function isSimplifiedChinese(locale: string): boolean {
  return /^zh(?:-CN|-Hans(?:-.*)?)?$/i.test(locale);
}

// Electron's product name also selects the data directory and Dev update policy.
// Localize window/menu text only, never app.name itself.
export function desktopDisplayName(productName: string, locale: string): string {
  if (!isSimplifiedChinese(locale)) return productName;
  if (productName === "QianDaoLake") return "千岛湖";
  if (productName === "QianDaoLake Dev") return "千岛湖 Dev";
  return productName;
}
