/**
 * Dark mode only works while components take their colours from the names in `styles/`. These tests stop
 * a raw colour from coming back, and a light colour from being forgotten in dark.
 */
import { describe, expect, it } from 'vitest';

const sources = import.meta.glob<string>(['/src/**/*.{ts,tsx}', '!/src/**/*.test.{ts,tsx}', '!/src/test/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** These keep their own colours in both themes: what is drawn on the map, and what is printed on paper. */
const FIXED = [
  '/src/components/map/markers.ts',
  '/src/features/map/DriverLayer.tsx',
  '/src/features/map/MapPage.tsx', // the traffic legend
  '/src/features/map/RouteLayer.tsx',
  '/src/features/map/pins/pinIcon.ts',
  '/src/features/map/widget/DriverWidget.tsx', // a driver's own colour on the map
  '/src/features/finance/ZoneMapPage.tsx',
  '/src/features/finance/rateCardReceipt.ts',
  '/src/features/quotes/QuickQuoteModal.tsx', // the printed estimate
  '/src/features/tasks/components/AddressAutocomplete.tsx',
  '/src/features/tasks/components/DriverLocationModal.tsx',
  '/src/features/tasks/components/DriverProximityMap.tsx',
  '/src/features/clients/components/SignatureSpotsEditor.tsx', // the sample document
  '/src/lib/theme.ts', // the browser's own bar
];

const RAW = [
  /(?<![&\w])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/i,
  /\brgba?\(/,
  /\bhsla?\(/,
  /\b(?:bg|text|border|ring|fill|stroke|from|to|via|divide|outline|shadow|decoration|accent|caret|placeholder)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b/,
];

describe('colours', () => {
  it('are named in every component', () => {
    const found = Object.entries(sources)
      .filter(([file]) => !FIXED.includes(file))
      .flatMap(([file, text]) =>
        text
          .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
          .split('\n')
          .flatMap((line, i) => (RAW.some((r) => r.test(line.replace(/(^|\s)\/\/.*$/, ''))) ? [`${file}:${i + 1}  ${line.trim().slice(0, 120)}`] : [])),
      );
    expect(found).toEqual([]);
  });

  it('have a dark value for every light one', async () => {
    // Read from the disk: in tests a style file is empty for `import`. A variable, because this project has no Node types.
    const node = 'node:fs';
    const theme: string = (await import(/* @vite-ignore */ node)).readFileSync('src/styles/theme.css', 'utf8');
    const [light, dark] = theme.split('@media screen');
    const names = (css: string) => new Set([...css.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]));
    const own = names(dark);
    // Named after another colour, so it changes along with that one.
    const follows = (name: string) => new RegExp(`${name}:\\s*var\\(--[\\w-]+\\)\\s*;`).test(light);
    // Paper is white in both.
    expect([...names(light)].filter((name) => !own.has(name) && !follows(name))).toEqual(['--paper']);
  });
});
