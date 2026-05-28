import type { Config } from 'tailwindcss';

/**
 * ViewMark visual system — small, local, opinionated.
 *
 * The palette is a single dark SaaS / 3D-review theme: deep neutral
 * canvas, layered card surfaces, and tight accent ramps for severity
 * (critical / warning / info), conversion status (ready / processing /
 * failed / disabled), and the AI surface (violet).
 *
 * Why local: the entire app is one product surface, and the rest of the
 * monorepo (workers, packages) ships no UI. A design-system package
 * would be overkill — these tokens live next to the only consumer.
 */
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Neutral ramp. 950 is the page background; 900/800 are card
        // surfaces; 700/600 are borders + chips; 500/400 are muted
        // foreground; 200/100/50 are text.
        ink: {
          50: '#f5f6fa',
          100: '#e6e8ee',
          200: '#c8ccd6',
          400: '#5b6379',
          500: '#3a4053',
          600: '#2a2f3e',
          700: '#1f2330',
          800: '#171a23',
          900: '#11131a',
          950: '#0a0b0e',
        },

        // AI surface accent — violet. Kept far from the severity ramp
        // (red/amber/blue) so it never reads as "an issue".
        accent: {
          50: '#f3eeff',
          200: '#cabcff',
          400: '#9171ff',
          500: '#7c5cff',
          600: '#6747e5',
          700: '#4d33b3',
        },

        // Severity ramp — the only places we use red/amber/blue.
        severity: {
          critical: {
            50: '#fee2e2',
            300: '#fca5a5',
            400: '#f87171',
            500: '#ef4444',
            900: '#7f1d1d',
          },
          warning: {
            50: '#fef3c7',
            300: '#fcd34d',
            400: '#facc15',
            500: '#eab308',
            900: '#713f12',
          },
          info: {
            50: '#dbeafe',
            300: '#93c5fd',
            400: '#60a5fa',
            500: '#3b82f6',
            900: '#1e3a8a',
          },
        },

        // Conversion / processing state ramp. `ready` is the only place
        // we use green in the product, so green always reads as "done".
        status: {
          ready: {
            300: '#86efac',
            400: '#4ade80',
            500: '#22c55e',
            900: '#14532d',
          },
          processing: {
            300: '#fcd34d',
            400: '#facc15',
            500: '#eab308',
            900: '#713f12',
          },
          failed: {
            300: '#fca5a5',
            400: '#f87171',
            500: '#ef4444',
            900: '#7f1d1d',
          },
          disabled: {
            300: '#94a3b8',
            400: '#64748b',
            500: '#475569',
            900: '#1e293b',
          },
        },
      },

      // Soft shadows + inset highlight; subtle on a dark surface.
      boxShadow: {
        card: '0 1px 0 0 rgba(255,255,255,0.02) inset, 0 1px 2px 0 rgba(0,0,0,0.4)',
        elevated:
          '0 1px 0 0 rgba(255,255,255,0.04) inset, 0 8px 24px -8px rgba(0,0,0,0.6), 0 2px 6px 0 rgba(0,0,0,0.3)',
        glow: '0 0 0 1px rgba(124,92,255,0.18), 0 8px 32px -12px rgba(124,92,255,0.35)',
      },

      borderRadius: {
        card: '10px',
      },

      fontFamily: {
        sans: [
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'Inter',
          'Segoe UI',
          'Roboto',
          'Helvetica Neue',
          'Arial',
          'sans-serif',
        ],
        mono: [
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Consolas',
          'Liberation Mono',
          'monospace',
        ],
      },
    },
  },
  plugins: [],
};

export default config;
