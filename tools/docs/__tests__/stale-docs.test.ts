/**
 * @jest-environment node
 *
 * Which generated files are stale, worked out the same way on every platform.
 * On Windows the files found on disk come back with backslashes and, in a
 * checkout with core.autocrlf, with CRLF line endings; neither may make a
 * current file look stale, or `npm run docs` deletes and rewrites every one.
 */
import { staleOf } from "../write-docs";

const files = new Map([
  ["docs/reference/README.md", "# Reference\n\nIndex.\n"],
  ["docs/reference/script-kit/walls.md", "# Walls\n"],
  ["llms.txt", "# MutinyBIM\n"],
]);

describe("staleOf", () => {
  it("counts a file found on disk with Windows separators as the generated one", () => {
    const onDisk = ["docs\\reference\\README.md", "docs\\reference\\script-kit\\walls.md"];
    const read = (path: string): string | undefined => files.get(path);
    expect(staleOf(files, onDisk, read)).toEqual({ changed: [], extra: [] });
  });

  it("counts a file checked out with CRLF line endings as current", () => {
    const onDisk = ["docs/reference/README.md", "docs/reference/script-kit/walls.md"];
    const read = (path: string): string | undefined => files.get(path)?.replace(/\n/g, "\r\n");
    expect(staleOf(files, onDisk, read)).toEqual({ changed: [], extra: [] });
  });

  it("still finds a changed, a missing and a leftover file, with forward slashes", () => {
    const onDisk = ["docs\\reference\\README.md", "docs\\reference\\old-page.md"];
    const read = (path: string): string | undefined =>
      path === "docs/reference/README.md" ? "# Reference\r\n\r\nOld index.\r\n" : path === "llms.txt" ? files.get(path) : undefined;
    expect(staleOf(files, onDisk, read)).toEqual({
      changed: ["docs/reference/README.md", "docs/reference/script-kit/walls.md"],
      extra: ["docs/reference/old-page.md"],
    });
  });
});
