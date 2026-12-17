import assert from 'node:assert/strict';
import test from 'node:test';
import {
  THEME_BOOT_SCRIPT,
  THEME_PALETTE,
  THEME_STORAGE_KEY,
  contrastRatio,
  parseStoredTheme,
  resolveTheme,
} from './theme';
import { COMMUNITY_COLORS_DARK, COMMUNITY_COLORS_LIGHT } from '../components/types';

test('theme parsing and system fallback obey nihiltheos-theme contract', () => {
  assert.equal(THEME_STORAGE_KEY, 'nihiltheos-theme');
  assert.equal(parseStoredTheme('dark'), 'dark');
  assert.equal(parseStoredTheme('light'), 'light');
  assert.equal(parseStoredTheme('system'), null);
  assert.equal(parseStoredTheme(null), null);

  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme(null, true), 'dark');
  assert.equal(resolveTheme(null, false), 'light');
  assert.equal(resolveTheme('invalid', true), 'dark');

  assert.ok(THEME_BOOT_SCRIPT.includes('nihiltheos-theme'));
  assert.ok(THEME_BOOT_SCRIPT.includes('data-theme'));
  assert.ok(THEME_BOOT_SCRIPT.includes('colorScheme'));
});

test('Dark and Light text/surface pairs satisfy WCAG AA (>= 4.5:1) and graphical/UI pairs (>= 3.0:1)', () => {
  for (const mode of ['light', 'dark'] as const) {
    const t = THEME_PALETTE[mode];

    // Primary ink across canvas, elevated surface, hover, and composited drawer glass
    assert.ok(contrastRatio(t.inkPrimary, t.canvas) >= 4.5, `${mode} primary/canvas`);
    assert.ok(contrastRatio(t.inkPrimary, t.surface) >= 4.5, `${mode} primary/surface`);
    assert.ok(contrastRatio(t.inkPrimary, t.surfaceHover) >= 4.5, `${mode} primary/hover`);
    assert.ok(contrastRatio(t.inkPrimary, t.drawerGlassComposited) >= 4.5, `${mode} primary/glass`);

    // Secondary ink across canvas, surface, hover
    assert.ok(contrastRatio(t.inkSecondary, t.canvas) >= 4.5, `${mode} secondary/canvas`);
    assert.ok(contrastRatio(t.inkSecondary, t.surface) >= 4.5, `${mode} secondary/surface`);
    assert.ok(contrastRatio(t.inkSecondary, t.surfaceHover) >= 4.5, `${mode} secondary/hover`);

    // Muted ink across canvas, surface, hover
    assert.ok(contrastRatio(t.inkMuted, t.canvas) >= 4.5, `${mode} muted/canvas`);
    assert.ok(contrastRatio(t.inkMuted, t.surface) >= 4.5, `${mode} muted/surface`);
    assert.ok(contrastRatio(t.inkMuted, t.surfaceHover) >= 4.5, `${mode} muted/hover`);

    // Brass / Bronze and Teal accents
    assert.ok(contrastRatio(t.accentPrimary, t.canvas) >= 4.5, `${mode} accentPrimary/canvas`);
    assert.ok(contrastRatio(t.accentPrimary, t.surface) >= 4.5, `${mode} accentPrimary/surface`);
    assert.ok(contrastRatio(t.accentPrimaryInk, t.surfaceHover) >= 4.5, `${mode} accentPrimaryInk/hover`);
    assert.ok(contrastRatio(t.accentOn, t.accentPrimary) >= 4.5, `${mode} accentOn/accentPrimary`);
    assert.ok(contrastRatio(t.accentSecondary, t.canvas) >= 4.5, `${mode} teal/canvas`);
    assert.ok(contrastRatio(t.accentSecondary, t.surface) >= 4.5, `${mode} teal/surface`);
    assert.ok(contrastRatio(t.accentSecondary, t.surfaceHover) >= 4.5, `${mode} teal/hover`);
    assert.ok(contrastRatio(t.accentSecondaryOn, t.accentSecondary) >= 4.5, `${mode} tealOn/teal`);

    // Status inks
    assert.ok(contrastRatio(t.danger, t.surface) >= 4.5, `${mode} danger/surface`);
    assert.ok(contrastRatio(t.success, t.surface) >= 4.5, `${mode} success/surface`);
    assert.ok(contrastRatio(t.warning, t.surface) >= 4.5, `${mode} warning/surface`);

    // Graph legibility: labels >= 4.5:1, edges and paradox ring >= 3.0:1
    assert.ok(contrastRatio(t.graphLabel, t.graphCanvas) >= 4.5, `${mode} graphLabel/canvas`);
    assert.ok(contrastRatio(t.graphEdge, t.graphCanvas) >= 3.0, `${mode} graphEdge/canvas`);
    assert.ok(contrastRatio(t.graphParadoxRing, t.graphCanvas) >= 3.0, `${mode} paradoxRing/canvas`);
  }

  for (const hex of COMMUNITY_COLORS_LIGHT) {
    assert.ok(
      contrastRatio(hex, THEME_PALETTE.light.graphCanvas) >= 3.0,
      `light community ${hex} contrast`,
    );
  }
  for (const hex of COMMUNITY_COLORS_DARK) {
    assert.ok(
      contrastRatio(hex, THEME_PALETTE.dark.graphCanvas) >= 3.0,
      `dark community ${hex} contrast`,
    );
  }
});
