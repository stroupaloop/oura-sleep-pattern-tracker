import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(process.cwd(), "src/app/dashboard");

// Static text with no data behind it.
const PUBLIC_CONTENT = ["methodology/page.tsx"];

const pages = readdirSync(root, { recursive: true })
  .map((file) => String(file).replaceAll("\\", "/"))
  .filter((file) => /(^|\/)page\.tsx$/.test(file));

describe("dashboard page guards", () => {
  it("finds the dashboard pages", () => {
    expect(pages).toContain("page.tsx");
    expect(pages.length).toBeGreaterThan(10);
  });

  it.each(pages.filter((page) => !PUBLIC_CONTENT.includes(page)))(
    "%s checks for a signed-in user before anything else",
    (page) => {
      const source = readFileSync(join(root, page), "utf8");
      const body = source.slice(source.indexOf("export default async function"));
      expect(body).toMatch(
        /^export default async function \w+\([\s\S]*?\) \{\n {2}((?:const user = )?await requireUser\(\);|const session = await auth\(\);\n {2}if \(!session\?\.user\) redirect\("\/login"\);)/
      );
    }
  );

  it.each(PUBLIC_CONTENT)("%s reads no data", (page) => {
    const source = readFileSync(join(root, page), "utf8");
    expect(source).not.toMatch(/@\/lib\/db|await /);
  });
});
