// Screenshot uploads in UI Testing accept only these image formats. The file
// picker's `accept` attribute is only a hint (the user can pick "All files"),
// so every selected file is checked here as well.

export const SUPPORTED_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'] as const;
export const SUPPORTED_IMAGE_ACCEPT = '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp';
const SUPPORTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

export const isSupportedImageFile = (file: { name: string; type?: string }): boolean => {
  const extension = (file.name.split('.').pop() || '').toLowerCase();
  if (!(SUPPORTED_IMAGE_EXTENSIONS as readonly string[]).includes(extension)) return false;
  // Some systems leave the type empty; the extension decides then.
  return !file.type || SUPPORTED_IMAGE_MIME.has(file.type.toLowerCase());
};

/** Splits selected files into supported images and an error for the rest (null when all are fine). */
export const splitSupportedImages = <T extends { name: string; type?: string }>(files: T[]): { accepted: T[]; error: string | null } => {
  const accepted = files.filter(isSupportedImageFile);
  const rejected = files.filter(file => !isSupportedImageFile(file));
  return {
    accepted,
    error: rejected.length === 0
      ? null
      : `${rejected.map(file => file.name).join(', ')} ${rejected.length === 1 ? 'is' : 'are'} not supported. Upload PNG, JPG, JPEG or WEBP images only.`
  };
};
