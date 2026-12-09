/**
 * Writes the Script Generator's Target URL into the generated suite's
 * environment files. The AI (or the fallback template) could leave a
 * placeholder such as https://example.com, so BASE_URL in .env did not match
 * the URL the user entered.
 */
export interface EnvSuiteFile {
  path: string;
  content: string;
}

/** Adds https:// when the scheme is missing; '' for an empty value. */
export const normalizeBaseUrl = (raw: string | undefined): string => {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
};

const baseName = (path: string) => path.replace(/\\/g, '/').split('/').pop() || path;
const isEnvFile = (path: string) => /^\.env(\.[\w-]+)?$/i.test(baseName(path)) && !/\.(example|sample|template)$/i.test(baseName(path));
const isPropertiesConfig = (path: string) => /^(config|application|env|environment)[\w-]*\.properties$/i.test(baseName(path));

const ENV_KEYS = /^(\s*(?:export\s+)?)(BASE_URL|BASEURL|APP_URL|APPLICATION_URL|TARGET_URL)(\s*=\s*)(.*)$/gim;
const PROPERTY_KEYS = /^(\s*)(base\.url|baseUrl|base_url|BASE_URL|app\.url|appUrl|url)(\s*[=:]\s*)(.*)$/gm;

export const applyBaseUrlToEnvFiles = <T extends EnvSuiteFile>(files: T[], rawUrl: string | undefined): T[] => {
  const url = normalizeBaseUrl(rawUrl);
  if (!url || !Array.isArray(files)) return files;
  return files.map(file => {
    if (typeof file?.content !== 'string') return file;
    if (isEnvFile(file.path)) {
      let found = false;
      let content = file.content.replace(ENV_KEYS, (_line, prefix, key, separator) => {
        found = true;
        return `${prefix}${key}${separator}${url}`;
      });
      if (!found) content = `BASE_URL=${url}\n${content}`;
      return { ...file, content };
    }
    if (isPropertiesConfig(file.path)) {
      const content = file.content.replace(PROPERTY_KEYS, (_line, prefix, key, separator) => `${prefix}${key}${separator}${url}`);
      return { ...file, content };
    }
    return file;
  });
};
