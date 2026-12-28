/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,jsx,ts,tsx}",
    "./scripts/prerender.mjs",
  ],
  theme: {
    extend: {
      screens: {
        xs: '420px',
      },
      colors: {
        bg: '#0E0E11',        // Темный фон
        panel: '#151518',     // Панели
        panelLight: '#1C1C22',// Активные элементы
        border: '#2A2A33',    // Рамки
        silver: '#C0C5CE',    // Серебро (акцент)
        text: '#E2E4E9',      // Белый текст
        muted: '#8C919B',     // Серый текст (контраст ≥ 5.3:1 на panelLight)
        danger: '#E74C3C',
      },
    },
  },
  plugins: [
    function ({ addVariant }) {
      // «Десктопный» вид только для точного указателя (мышь/трекпад).
      // На планшетах и тач-ноутбуках даже при ширине ≥1024px остаётся touch-UI.
      addVariant('desktop', '@media (min-width: 1024px) and (pointer: fine)')
    },
  ],
}