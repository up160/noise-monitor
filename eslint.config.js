import js from "@eslint/js";

export default [
  js.configs.recommended,
  {
    languageOptions: {
      globals: {
        Buffer: false,
        TextDecoder: false,
        URL: false,
        clearInterval: false,
        console: false,
        process: false,
        setInterval: false,
        structuredClone: false,
      },
    },
  },
];
