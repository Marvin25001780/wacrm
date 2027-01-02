import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vendored minified opus-recorder encoder worker (served statically).
    "public/opus/**",
    // Local-only scratch directories/files (untracked; not part of the repo).
    ".opencode/**",
    "CV_Krece/**",
    "analisis-*.js",
    "extractor-lotto-historico.js",
    "cartera-cero/**",
    "chatwoot/**",
    "n8n/**",
    "recepcionista-ia/**",
    "supabase/preflight/**",
    "scripts/tmp-*",
    "scripts/scrape-lottoactivo-2026.mjs",
  ]),
  {
    rules: {
      // These React Compiler rules are new in eslint-plugin-react-hooks v7.
      // Keep them visible as warnings instead of failing CI; tracked code has
      // pre-existing patterns that should be migrated gradually.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react-hooks/purity": "warn",
    },
  },
]);

export default eslintConfig;
