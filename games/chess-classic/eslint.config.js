import js from "@eslint/js";
import globals from "globals";

const forbiddenPlatformImports = [
  "@console/api",
  "@console/data",
  "@console/shared",
  "@parthgoyal123/console-sdk-shared",
];

export default [
  {
    ignores: ["dist/**"],
  },
  {
    files: ["client/**/*.js", "server/**/*.js"],
    ...js.configs.recommended,
    languageOptions: {
      ...js.configs.recommended.languageOptions,
      globals: globals.browser,
    },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: forbiddenPlatformImports.map((name) => ({
            name,
            message: "Games may only depend on their public SDKs and declared package dependencies.",
          })),
          patterns: [
            {
              group: ["../**/apps/**", "../**/packages/data/**"],
              message: "Games must not reach into application or data-package source via relative imports.",
            },
          ],
        },
      ],
    },
  },
];
