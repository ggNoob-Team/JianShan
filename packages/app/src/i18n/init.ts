import { createInstance } from "i18next";

export const i18n = createInstance();

type InitReporter = (message: string, error: unknown) => void;

export function observeI18nInit(
  initPromise: Promise<unknown>,
  report: InitReporter = console.error,
): void {
  initPromise.catch((error: unknown) => {
    report("[i18n] Failed to initialize", error);
  });
}

// Metro re-evaluates the locale importer on HMR, not this module. Reload already
// loaded locales onto the mounted i18next singleton and leave lazy locales untouched.
export async function refreshLoadedTranslations(
  readLocale: (locale: string) => Promise<object | undefined>,
): Promise<void> {
  await Promise.all(
    Object.keys(i18n.store.data).map(async (locale) => {
      const resources = await readLocale(locale);
      if (!resources || typeof resources !== "object") return;
      i18n.removeResourceBundle(locale, "translation");
      i18n.addResourceBundle(locale, "translation", resources, true, true);
    }),
  );
  await i18n.changeLanguage(i18n.language);
}
