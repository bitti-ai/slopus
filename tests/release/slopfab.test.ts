import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("ships the same DirectStorage DLLs that SlopFab extracts on Windows", () => {
  const runtime = (name: string) => readFileSync(new URL(`../../lib/slopfab/${name}`, import.meta.url));
  const slopfab = runtime("slopfab.dll");
  for (const name of ["dstorage.dll", "dstoragecore.dll"]) {
    const dll = runtime(name);
    expect(dll.toString("ascii", 0, 2), `Run git lfs pull to restore ${name}`).toBe("MZ");
    // SlopFab embeds both complete binaries as uncompressed RCDATA resources.
    expect(slopfab.includes(dll), `slopfab.dll must embed the packaged ${name}`).toBe(true);
  }
});
