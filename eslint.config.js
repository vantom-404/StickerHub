// ESLint flat config (L-8) — minimal: typescript-eslint recommended +
// react-hooks recommended, for the client sources and the Vite config.
// Run with: npm run lint
import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", "worker/**", "server/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // eslint-plugin-react-hooks v6: the flat config is `configs["flat/recommended"]`.
  reactHooks.configs["flat/recommended"],
  {
    files: ["client/src/**/*.{ts,tsx}"],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  {
    files: ["vite.config.ts"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
);
