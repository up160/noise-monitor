import { builtinRules } from "eslint/use-at-your-own-risk";

/** ESLint's own recommended rules, which it otherwise shares only through another package. */
const recommended = [...builtinRules]
  .filter(([, rule]) => rule.meta.docs.recommended)
  .map(([name]) => [name, "error"]);

export default [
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
    rules: Object.fromEntries(recommended),
  },
];
