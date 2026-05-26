import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Brand-neutral dark palette — tune later.
        ink: {
          950: '#0a0b0e',
          900: '#11131a',
          800: '#171a23',
          700: '#1f2330',
          600: '#2a2f3e',
          500: '#3a4053',
          400: '#5b6379',
          200: '#c8ccd6',
        },
      },
    },
  },
  plugins: [],
};

export default config;
