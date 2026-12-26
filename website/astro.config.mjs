import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://www.tryscalar.xyz",
  build: { format: "file", assets: "scalar-site/assets" },
  // The public site has its own CSS and can build without the Next app.
  vite: { css: { postcss: { plugins: [] } } },
  devToolbar: { enabled: false },
});
