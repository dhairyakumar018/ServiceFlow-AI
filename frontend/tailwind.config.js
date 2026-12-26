/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        navy: {
          900: "#0B1526",
          800: "#10213A",
          700: "#1B3254",
          600: "#284673",
        },
      },
    },
  },
  plugins: [],
};
