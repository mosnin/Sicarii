import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://tryscalar.xyz",
  build: { format: "file", assets: "scalar-site/assets" },
  devToolbar: { enabled: false },
});
