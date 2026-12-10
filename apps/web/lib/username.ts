export const usernameInput = {
  minLength: 3,
  maxLength: 40,
  pattern: '[A-Za-z0-9_]{3,40}',
  autoCapitalize: 'none',
  spellCheck: false,
  title: 'Use 3–40 letters, numbers, or underscores.',
} as const;
