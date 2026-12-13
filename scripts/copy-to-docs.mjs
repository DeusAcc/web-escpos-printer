// GitHub Pages serves only docs/: copy the built library next to the demo.
import { cpSync, rmSync } from "node:fs";
rmSync(new URL("../docs/lib", import.meta.url), { recursive: true, force: true });
cpSync(new URL("../dist", import.meta.url), new URL("../docs/lib", import.meta.url), {
  recursive: true,
  filter: (p) => !p.endsWith(".d.ts"),
});
