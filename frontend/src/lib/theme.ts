/** Colour mode: the user's preference ("system" follows the OS) and the mode actually shown. */
export type ThemePref = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

// Keep in sync with the boot script in index.html, which applies the mode before first paint.
const STORAGE_KEY = 'watr-theme';
const THEME_COLOR: Record<Theme, string> = { light: '#eef1f5', dark: '#0b0f14' };

const darkQuery = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null);

export function readThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function saveThemePref(pref: ThemePref): void {
  try {
    if (pref === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // Private mode / storage disabled: the choice just won't persist.
  }
}

export function resolveTheme(pref: ThemePref): Theme {
  if (pref !== 'system') return pref;
  return darkQuery()?.matches ? 'dark' : 'light';
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
}

/** Calls `onChange` when the OS colour scheme flips; returns an unsubscribe function. */
export function watchSystemTheme(onChange: () => void): () => void {
  const q = darkQuery();
  if (!q) return () => {};
  q.addEventListener('change', onChange);
  return () => q.removeEventListener('change', onChange);
}
