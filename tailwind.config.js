/** @type {import('tailwindcss').Config} */
// Alle Farben kommen aus CSS-Variablen (src/index.css) – so lassen sich die
// Farbwelten zur Laufzeit umschalten. „white" ist bewusst auf die Textfarbe
// („ink") gelegt: text-white/60, bg-white/5 usw. funktionieren damit in
// dunklen UND hellen Designs.
const v = (n) => `rgb(var(--c-${n}) / <alpha-value>)`

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  future: { hoverOnlyWhenSupported: true },
  theme: {
    extend: {
      colors: {
        bg: v('bg'),
        surface: v('surface'),
        surface2: v('surface2'),
        white: v('ink'),
        ink: v('ink'),
        primary: v('primary'),
        'on-primary': v('on-primary'),
        accent: v('accent'),
        'on-accent': v('on-accent'),
        success: v('success'),
        danger: v('danger'),
        'on-danger': v('on-danger')
      },
      fontFamily: {
        sans: ['"Inter Variable"', 'Inter', 'system-ui', 'Helvetica', 'Arial', 'sans-serif'],
        display: ['Sora', '"Inter Variable"', 'system-ui', 'sans-serif']
      },
      keyframes: {
        pop: { '0%': { transform: 'scale(0.8)', opacity: '0' }, '100%': { transform: 'scale(1)', opacity: '1' } },
        slideup: { '0%': { transform: 'translateY(16px)', opacity: '0' }, '100%': { transform: 'translateY(0)', opacity: '1' } }
      },
      animation: {
        pop: 'pop 0.25s ease-out',
        slideup: 'slideup 0.3s ease-out'
      }
    }
  },
  plugins: []
}
