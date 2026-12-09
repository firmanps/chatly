export function avatarUrl(value: string | null | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      ['res.cloudinary.com', 'lh3.googleusercontent.com'].includes(url.hostname)
    ) {
      return url.href;
    }
  } catch {
    return undefined;
  }
}
