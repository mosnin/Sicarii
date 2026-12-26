import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import routes from "./routes.json" with { type: "json" };

const target = fileURLToPath(
  new URL("../public/scalar-site/", import.meta.url),
);
await rm(target, { recursive: true, force: true });
await cp("dist/scalar-site/assets", target + "assets", { recursive: true });
await mkdir(target + "pages/product", { recursive: true });
for (const route of routes) {
  const path = route === "/" ? "/index.html" : route + ".html";
  await cp("dist" + path, target + "pages" + path);
}
