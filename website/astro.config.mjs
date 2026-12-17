import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://www.tryscalar.xyz",
  build: { format: "file", assets: "scalar-site/assets" },
  devToolbar: { enabled: false },
});
