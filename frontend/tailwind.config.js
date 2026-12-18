/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          blue: '#38bdf8',
          purple: '#8b5cf6',
          green: '#34d399',
          yellow: '#f59e0b',
          red: '#fb7185'
        },
        obsidian: {
          canvas: '#07090f',
          surface: '#0d121d',
          elevated: '#111827'
        }
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace']
      }
    },
  },
  plugins: [],
}
