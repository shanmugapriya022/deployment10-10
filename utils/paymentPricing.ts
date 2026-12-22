// Credit package prices, GST and currency rules. Shared by the server (which
// is the only place amounts are decided) and the browser (display only).
// All money is an integer in minor units: paise for INR, cents for USD.

export type PaymentCurrency = 'INR' | 'USD';
export type PaymentMethod = 'google_pay' | 'phonepe' | 'upi_qr' | 'card' | 'paypal';

export interface CreditPackage {
  id: string;
  name: string;
  credits: number;
  /** Base price in paise, before GST when GST is exclusive. */
  priceINR: number;
  /** USD price in cents. Used when live USD pricing is off or no rate is available. */
  priceUSD: number;
  active: boolean;
  sortOrder: number;
}

export interface PaymentSettings {
  gstRatePercent: number;
  /** false: GST is added on top of the listed INR price. */
  gstInclusive: boolean;
  /** GST on USD (export) payments. Off by default until the accountant confirms. */
  applyGstToUsd: boolean;
  /** 'live': USD = INR price / latest rate. 'fixed': the package's priceUSD. */
  usdPricing: 'live' | 'fixed';
  /** INR per USD used when no live or cached rate exists. */
  fallbackInrPerUsd: number;
  orderExpiryMinutes: number;
  creditValidityDays: number;
  companyName: string;
  companyAddress: string;
  companyGstin: string;
  /** Two-digit GST state code of the company, for CGST/SGST vs IGST. */
  companyStateCode: string;
  invoicePrefix: string;
}

export const DEFAULT_PAYMENT_SETTINGS: PaymentSettings = {
  gstRatePercent: 18,
  gstInclusive: false,
  applyGstToUsd: false,
  usdPricing: 'live',
  fallbackInrPerUsd: 92.35,
  orderExpiryMinutes: 15,
  creditValidityDays: 30,
  companyName: 'AutomatiQA',
  companyAddress: '',
  companyGstin: '',
  companyStateCode: '33',
  invoicePrefix: 'AQ'
};

export const DEFAULT_CREDIT_PACKAGES: CreditPackage[] = [
  { id: 'credits-100', name: '100 Credits', credits: 100, priceINR: 250000, priceUSD: 2707, active: true, sortOrder: 1 },
  { id: 'credits-500', name: '500 Credits', credits: 500, priceINR: 1250000, priceUSD: 13535, active: true, sortOrder: 2 },
  { id: 'credits-1000', name: '1,000 Credits', credits: 1000, priceINR: 2500000, priceUSD: 27072, active: true, sortOrder: 3 }
];

export const INR_METHODS: PaymentMethod[] = ['google_pay', 'phonepe', 'upi_qr'];
export const USD_METHODS: PaymentMethod[] = ['card', 'paypal'];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  google_pay: 'Google Pay',
  phonepe: 'PhonePe',
  upi_qr: 'Scan QR Code',
  card: 'Credit / Debit Card',
  paypal: 'PayPal'
};

export const currencyForCountry = (country: string | undefined | null): PaymentCurrency =>
  String(country || '').trim().toUpperCase() === 'IN' ? 'INR' : 'USD';

export const methodsForCurrency = (currency: PaymentCurrency): PaymentMethod[] =>
  currency === 'INR' ? INR_METHODS : USD_METHODS;

export const isMethodAllowed = (currency: PaymentCurrency, method: unknown): method is PaymentMethod =>
  typeof method === 'string' && (methodsForCurrency(currency) as string[]).includes(method);

const validRate = (rate: unknown): rate is number => typeof rate === 'number' && Number.isFinite(rate) && rate > 1 && rate < 1000;

/** USD cents for a package: live rate when enabled and known, else the stored USD price. */
export const usdCentsFor = (pkg: CreditPackage, settings: PaymentSettings, inrPerUsd?: number | null): number => {
  if (settings.usdPricing === 'live' && validRate(inrPerUsd)) return Math.round(pkg.priceINR / inrPerUsd);
  return pkg.priceUSD;
};

export interface OrderAmounts {
  currency: PaymentCurrency;
  baseAmount: number;
  taxAmount: number;
  totalAmount: number;
  taxRatePercent: number;
  /** INR per USD used for a USD price, when a live rate was used. */
  exchangeRate?: number;
}

/** The amount a customer pays. The server calls this; the browser only shows the result. */
export const computeOrderAmounts = (
  pkg: CreditPackage,
  currency: PaymentCurrency,
  settings: PaymentSettings,
  inrPerUsd?: number | null
): OrderAmounts => {
  const listed = currency === 'INR' ? pkg.priceINR : usdCentsFor(pkg, settings, inrPerUsd);
  const taxed = currency === 'INR' || settings.applyGstToUsd;
  const rate = taxed ? Math.max(0, settings.gstRatePercent) : 0;
  let baseAmount = listed;
  let taxAmount = 0;
  if (rate > 0) {
    if (settings.gstInclusive) {
      baseAmount = Math.round((listed * 100) / (100 + rate));
      taxAmount = listed - baseAmount;
    } else {
      taxAmount = Math.round((listed * rate) / 100);
    }
  }
  const usedLiveRate = currency === 'USD' && settings.usdPricing === 'live' && validRate(inrPerUsd);
  return {
    currency,
    baseAmount,
    taxAmount,
    totalAmount: baseAmount + taxAmount,
    taxRatePercent: rate,
    ...(usedLiveRate ? { exchangeRate: inrPerUsd as number } : {})
  };
};

export interface GstSplit { cgst: number; sgst: number; igst: number }

/** Same state as the company: CGST + SGST. Other state or unknown: IGST. */
export const splitGst = (taxAmount: number, customerStateCode: string | undefined, companyStateCode: string): GstSplit => {
  if (taxAmount <= 0) return { cgst: 0, sgst: 0, igst: 0 };
  if (customerStateCode && companyStateCode && customerStateCode === companyStateCode) {
    const cgst = Math.floor(taxAmount / 2);
    return { cgst, sgst: taxAmount - cgst, igst: 0 };
  }
  return { cgst: 0, sgst: 0, igst: taxAmount };
};

export const formatMoney = (minor: number, currency: PaymentCurrency): string => {
  const value = (minor || 0) / 100;
  return currency === 'INR'
    ? `₹${value.toLocaleString('en-IN', { minimumFractionDigits: value % 1 ? 2 : 0, maximumFractionDigits: 2 })}`
    : `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export const perCredit = (totalMinor: number, credits: number): number => (credits > 0 ? Math.round(totalMinor / credits) : 0);

const GSTIN_PATTERN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const normalizeGstin = (value: unknown): string => String(value || '').toUpperCase().replace(/\s+/g, '');
export const isValidGstin = (value: unknown): boolean => GSTIN_PATTERN.test(normalizeGstin(value));

export const INDIAN_STATES: { code: string; name: string }[] = [
  { code: '35', name: 'Andaman and Nicobar Islands' }, { code: '37', name: 'Andhra Pradesh' }, { code: '12', name: 'Arunachal Pradesh' },
  { code: '18', name: 'Assam' }, { code: '10', name: 'Bihar' }, { code: '04', name: 'Chandigarh' }, { code: '22', name: 'Chhattisgarh' },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu' }, { code: '07', name: 'Delhi' }, { code: '30', name: 'Goa' },
  { code: '24', name: 'Gujarat' }, { code: '06', name: 'Haryana' }, { code: '02', name: 'Himachal Pradesh' }, { code: '01', name: 'Jammu and Kashmir' },
  { code: '20', name: 'Jharkhand' }, { code: '29', name: 'Karnataka' }, { code: '32', name: 'Kerala' }, { code: '38', name: 'Ladakh' },
  { code: '31', name: 'Lakshadweep' }, { code: '23', name: 'Madhya Pradesh' }, { code: '27', name: 'Maharashtra' }, { code: '14', name: 'Manipur' },
  { code: '17', name: 'Meghalaya' }, { code: '15', name: 'Mizoram' }, { code: '13', name: 'Nagaland' }, { code: '21', name: 'Odisha' },
  { code: '34', name: 'Puducherry' }, { code: '03', name: 'Punjab' }, { code: '08', name: 'Rajasthan' }, { code: '11', name: 'Sikkim' },
  { code: '33', name: 'Tamil Nadu' }, { code: '36', name: 'Telangana' }, { code: '16', name: 'Tripura' }, { code: '09', name: 'Uttar Pradesh' },
  { code: '05', name: 'Uttarakhand' }, { code: '19', name: 'West Bengal' }
];

export const COUNTRIES: { code: string; name: string }[] = [
  { code: 'IN', name: 'India' }, { code: 'US', name: 'United States' }, { code: 'GB', name: 'United Kingdom' },
  { code: 'AE', name: 'United Arab Emirates' }, { code: 'AU', name: 'Australia' }, { code: 'CA', name: 'Canada' },
  { code: 'DE', name: 'Germany' }, { code: 'FR', name: 'France' }, { code: 'NL', name: 'Netherlands' }, { code: 'IE', name: 'Ireland' },
  { code: 'SG', name: 'Singapore' }, { code: 'MY', name: 'Malaysia' }, { code: 'SA', name: 'Saudi Arabia' }, { code: 'QA', name: 'Qatar' },
  { code: 'JP', name: 'Japan' }, { code: 'NZ', name: 'New Zealand' }, { code: 'ZA', name: 'South Africa' }, { code: 'LK', name: 'Sri Lanka' },
  { code: 'NP', name: 'Nepal' }, { code: 'BD', name: 'Bangladesh' }, { code: 'OTHER', name: 'Other country' }
];

export interface BillingProfile {
  country: string;
  name: string;
  companyName?: string;
  addressLine: string;
  city: string;
  /** Indian GST state code, or a free-text region outside India. */
  state: string;
  postalCode: string;
  gstin?: string;
}

/** Returns an error message, or null when the profile is complete and valid. */
export const billingProfileError = (profile: Partial<BillingProfile> | null | undefined): string | null => {
  if (!profile) return 'Billing details are required.';
  const text = (value: unknown, max: number) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
  if (!COUNTRIES.some(c => c.code === profile.country)) return 'Select your billing country.';
  if (!text(profile.name, 120)) return 'Enter the billing name.';
  if (profile.companyName && !text(profile.companyName, 160)) return 'Company name is too long.';
  if (!text(profile.addressLine, 300)) return 'Enter the billing address.';
  if (!text(profile.city, 80)) return 'Enter the city.';
  if (profile.country === 'IN') {
    if (!INDIAN_STATES.some(s => s.code === profile.state)) return 'Select the state.';
    if (!/^\d{6}$/.test(String(profile.postalCode || '').trim())) return 'Enter a 6-digit PIN code.';
    if (profile.gstin) {
      if (!isValidGstin(profile.gstin)) return 'GSTIN is not valid.';
      if (normalizeGstin(profile.gstin).slice(0, 2) !== profile.state) return 'GSTIN does not match the selected state.';
    }
  } else {
    if (!text(profile.state, 80)) return 'Enter the state or region.';
    if (!text(profile.postalCode, 20)) return 'Enter the postal code.';
    if (profile.gstin) return 'GSTIN applies to Indian customers only.';
  }
  return null;
};

export const cleanBillingProfile = (profile: Partial<BillingProfile>): BillingProfile => ({
  country: String(profile.country || '').trim().toUpperCase(),
  name: String(profile.name || '').trim(),
  ...(profile.companyName && String(profile.companyName).trim() ? { companyName: String(profile.companyName).trim() } : {}),
  addressLine: String(profile.addressLine || '').trim(),
  city: String(profile.city || '').trim(),
  state: String(profile.state || '').trim(),
  postalCode: String(profile.postalCode || '').trim(),
  ...(profile.gstin && normalizeGstin(profile.gstin) ? { gstin: normalizeGstin(profile.gstin) } : {})
});

/** Indian financial year label for a date, e.g. "2026-27" (April to March, IST). */
export const financialYear = (timestamp: number): string => {
  const ist = new Date(timestamp + 5.5 * 60 * 60 * 1000);
  const year = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
};

export const invoiceNumber = (prefix: string, timestamp: number, sequence: number): string =>
  `${prefix || 'AQ'}/${financialYear(timestamp)}/${String(sequence).padStart(6, '0')}`;

/** Checks a package edited by a Super Admin. Returns an error message or null. */
export const packageError = (pkg: Partial<CreditPackage>): string | null => {
  if (!pkg.id || !/^[a-z0-9-]{3,40}$/.test(pkg.id)) return 'Package ID must be 3-40 lowercase letters, digits or dashes.';
  if (!pkg.name || typeof pkg.name !== 'string' || !pkg.name.trim() || pkg.name.length > 80) return 'Enter a package name.';
  const whole = (value: unknown, min: number, max: number) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
  if (!whole(pkg.credits, 1, 1000000)) return 'Credits must be a whole number above 0.';
  if (!whole(pkg.priceINR, 100, 100000000)) return 'INR price must be at least ₹1.';
  if (!whole(pkg.priceUSD, 100, 10000000)) return 'USD price must be at least $1.';
  if (!whole(pkg.sortOrder, 0, 1000)) return 'Sort order must be 0-1000.';
  if (typeof pkg.active !== 'boolean') return 'Active must be on or off.';
  return null;
};

/** Checks payment settings edited by a Super Admin. Returns an error message or null. */
export const settingsError = (settings: Partial<PaymentSettings>): string | null => {
  const num = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
  if (!num(settings.gstRatePercent, 0, 50)) return 'GST rate must be 0-50%.';
  if (typeof settings.gstInclusive !== 'boolean' || typeof settings.applyGstToUsd !== 'boolean') return 'GST options are missing.';
  if (settings.usdPricing !== 'live' && settings.usdPricing !== 'fixed') return 'USD pricing must be live or fixed.';
  if (!num(settings.fallbackInrPerUsd, 10, 500)) return 'Fallback exchange rate must be 10-500.';
  if (!Number.isInteger(settings.orderExpiryMinutes) || !num(settings.orderExpiryMinutes, 5, 120)) return 'Order expiry must be 5-120 minutes.';
  if (!Number.isInteger(settings.creditValidityDays) || !num(settings.creditValidityDays, 1, 730)) return 'Credit validity must be 1-730 days.';
  const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max;
  if (!text(settings.companyName, 160) || !String(settings.companyName).trim()) return 'Enter the company name.';
  if (!text(settings.companyAddress, 400)) return 'Company address is too long.';
  if (settings.companyGstin && !isValidGstin(settings.companyGstin)) return 'Company GSTIN is not valid.';
  if (!INDIAN_STATES.some(s => s.code === settings.companyStateCode)) return 'Select the company state.';
  if (!text(settings.invoicePrefix, 10) || !/^[A-Z0-9-]{1,10}$/.test(String(settings.invoicePrefix))) return 'Invoice prefix must be 1-10 capital letters, digits or dashes.';
  return null;
};
