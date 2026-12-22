// "How do you know about AutomatiQA?" on the Create Account form.
// Shared by the form, the server check, the approval email and the approvals page.
// Keep the ids unchanged: they are saved with each registration.
export interface RegistrationSourceOption {
  id: string;
  label: string;
  // Set when the person must also type something, such as the media name.
  detailLabel?: string;
  detailPlaceholder?: string;
}

export const REGISTRATION_SOURCE_QUESTION = 'How do you know about AutomatiQA?';
export const REGISTRATION_SOURCE_DETAIL_MAX = 100;

export const REGISTRATION_SOURCES: RegistrationSourceOption[] = [
  { id: 'linkedin', label: 'LinkedIn' },
  { id: 'iitm_research_park', label: 'IITM Research Park' },
  { id: 'qaoncloud', label: 'QAonCloud' },
  { id: 'google', label: 'Google' },
  { id: 'social_media', label: 'Social Media', detailLabel: 'Social media name', detailPlaceholder: 'For example: Instagram, YouTube' },
  { id: 'others', label: 'Others', detailLabel: 'Please specify', detailPlaceholder: 'Tell us how you heard about us' }
];

export const findRegistrationSource = (id: unknown): RegistrationSourceOption | undefined =>
  REGISTRATION_SOURCES.find(option => option.id === String(id ?? '').trim());

export const normalizeSourceDetail = (id: unknown, detail: unknown): string =>
  findRegistrationSource(id)?.detailLabel
    ? String(detail ?? '').replace(/\s+/g, ' ').trim().slice(0, REGISTRATION_SOURCE_DETAIL_MAX)
    : '';

// Returns an empty string when the answer is complete.
export const getRegistrationSourceError = (id: unknown, detail: unknown): string => {
  const option = findRegistrationSource(id);
  if (!option) return 'Please select how you know about AutomatiQA.';
  if (option.detailLabel && normalizeSourceDetail(id, detail).length < 2) {
    return option.id === 'social_media'
      ? 'Please enter the social media name.'
      : 'Please specify how you know about AutomatiQA.';
  }
  return '';
};

// Text for people, such as "Social Media: Instagram". Empty when never answered.
export const formatRegistrationSource = (id: unknown, detail?: unknown): string => {
  const option = findRegistrationSource(id);
  if (!option) return '';
  const extra = normalizeSourceDetail(id, detail);
  return extra ? `${option.label}: ${extra}` : option.label;
};
