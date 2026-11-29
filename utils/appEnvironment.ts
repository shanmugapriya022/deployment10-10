export type AppEnvironment = 'production' | 'staging';

declare const __APP_ENVIRONMENT__: string | undefined;
declare const __APP_IS_DEV__: boolean | undefined;

const configuredEnvironment = String(typeof __APP_ENVIRONMENT__ !== 'undefined' ? __APP_ENVIRONMENT__ : '').trim().toLowerCase();
export const IS_LOCAL_DEVELOPMENT = typeof __APP_IS_DEV__ !== 'undefined' && __APP_IS_DEV__;

/**
 * The deployment build must set VITE_APP_ENVIRONMENT explicitly. Local Vite
 * development is treated as staging; production builds fail closed if unset.
 */
export const APP_ENVIRONMENT: AppEnvironment | null =
  configuredEnvironment === 'production' || configuredEnvironment === 'staging'
    ? configuredEnvironment
    : IS_LOCAL_DEVELOPMENT
      ? 'staging'
      : null;
