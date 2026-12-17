export type ThemeMode = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'nihiltheos-theme';

export interface ThemeTokens {
  canvas: string;
  surface: string;
  surfaceHover: string;
  drawerGlass: string;
  drawerGlassComposited: string;
  borderSubtle: string;
  borderStrong: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted: string;
  accentPrimary: string;
  accentPrimaryInk: string;
  accentOn: string;
  accentSecondary: string;
  accentSecondaryOn: string;
  danger: string;
  success: string;
  warning: string;
  graphCanvas: string;
  graphEdge: string;
  graphEdgeArrow: string;
  graphLabel: string;
  graphLabelHalo: string;
  graphHalo: string;
  graphParadoxRing: string;
  graphProvisional: string;
}

export const THEME_PALETTE: Record<ThemeMode, ThemeTokens> = {
  light: {
    canvas: '#F6F4EF',
    surface: '#FDFCF9',
    surfaceHover: '#EFECE4',
    drawerGlass: 'rgba(253, 252, 249, 0.88)',
    drawerGlassComposited: '#FCFBF8',
    borderSubtle: '#DCD6CA',
    borderStrong: '#B9B1A2',
    inkPrimary: '#181B20',
    inkSecondary: '#4B525C',
    inkMuted: '#616873',
    accentPrimary: '#8C672A',
    accentPrimaryInk: '#825E24',
    accentOn: '#FDFCF9',
    accentSecondary: '#2F6865',
    accentSecondaryOn: '#FDFCF9',
    danger: '#A8322E',
    success: '#286646',
    warning: '#9E5A1E',
    graphCanvas: '#FDFCF9',
    graphEdge: '#7A7368',
    graphEdgeArrow: '#7A7368',
    graphLabel: '#181B20',
    graphLabelHalo: '#FDFCF9',
    graphHalo: '#8C672A',
    graphParadoxRing: '#9E5A1E',
    graphProvisional: '#616873',
  },
  dark: {
    canvas: '#111316',
    surface: '#181B20',
    surfaceHover: '#20242B',
    drawerGlass: 'rgba(22, 25, 30, 0.86)',
    drawerGlassComposited: '#15181D',
    borderSubtle: '#2A2F38',
    borderStrong: '#3E4654',
    inkPrimary: '#ECEAE4',
    inkSecondary: '#A2A8B2',
    inkMuted: '#868E9A',
    accentPrimary: '#C6A467',
    accentPrimaryInk: '#C6A467',
    accentOn: '#111316',
    accentSecondary: '#6FA3A0',
    accentSecondaryOn: '#111316',
    danger: '#E57373',
    success: '#6BBF8A',
    warning: '#D4A154',
    graphCanvas: '#181B20',
    graphEdge: '#6E7785',
    graphEdgeArrow: '#7E8796',
    graphLabel: '#ECEAE4',
    graphLabelHalo: '#181B20',
    graphHalo: '#C6A467',
    graphParadoxRing: '#D4A154',
    graphProvisional: '#868E9A',
  },
};

export function parseStoredTheme(value: string | null | undefined): ThemeMode | null {
  if (value === 'dark' || value === 'light') return value;
  return null;
}

export function resolveTheme(
  stored: string | null | undefined,
  systemPrefersDark: boolean,
): ThemeMode {
  const parsed = parseStoredTheme(stored);
  if (parsed) return parsed;
  return systemPrefersDark ? 'dark' : 'light';
}

/**
 * Deterministic inline boot script executed in <head> before React hydration
 * to prevent FOUC / theme flash. Uses zero dynamic or user-supplied values.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var k='${THEME_STORAGE_KEY}';var s=null;try{s=window.localStorage.getItem(k);}catch(e){}var m=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;var t=(s==='dark'||s==='light')?s:(m?'dark':'light');var r=document.documentElement;if(t==='dark'){r.classList.add('dark');}else{r.classList.remove('dark');}r.setAttribute('data-theme',t);r.style.colorScheme=t;}catch(e){}})();`;

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) {
    throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
}
