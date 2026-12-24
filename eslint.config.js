import { createBaseConfig } from "./packages/eslint-config/base.js";

export default [
  ...createBaseConfig(import.meta.dirname),
  { ignores: ["neon.ts"] },
];
