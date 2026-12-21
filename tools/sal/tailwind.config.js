// Tailwind setup for /sal.html. Same values that used to live in the page's inline
// `tailwind.config` script when it was loaded through the runtime CDN.
module.exports = {
  content: ['./sal.html'],
  theme: {
    extend: {
      colors: {
        primary: '#FE2C55',
        secondary: '#000000',
        accent: '#FFFFFF',
        darkgray: '#121212',
        lightgray: '#F2F2F2',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
      },
    },
  },
};
