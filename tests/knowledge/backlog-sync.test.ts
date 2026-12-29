import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { filterPlannedForVisibility, parseSeverities } from "../../scripts/agent/issues-sync";

const root = process.cwd();
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");

describe("backlog sync and docs site visibility rules", () => {
  it("never triggers backlog-sync automatically on push to main", () => {
    const workflow = read(".github/workflows/backlog-sync.yml");
    expect(workflow).not.toMatch(/^\s*push:\s*$/m);
    expect(workflow).toMatch(/^\s*workflow_dispatch:\s*$/m);
  });

  it("defaults backlog-sync manual dispatch to dry-run and non-security severity", () => {
    const workflow = read(".github/workflows/backlog-sync.yml");
    const severityBlock = /severity:[\s\S]*?default:\s*(\S+)/.exec(workflow);
    const applyBlock = /apply:[\s\S]*?default:\s*(\S+)/.exec(workflow);
    expect(severityBlock?.[1]).toBeTruthy();
    expect(severityBlock?.[1]).not.toContain("security");
    expect(applyBlock?.[1]).toBe("false");
  });

  it("defaults issues:sync to bugs and never allows security issues on public repos", () => {
    expect([...parseSeverities([])]).toEqual(["bug"]);
    expect([...parseSeverities(["--severity", "all"])]).toEqual(["security", "bug", "gap", "debt"]);

    const items = [
      { id: "s1", severity: "security" as const },
      { id: "b1", severity: "bug" as const },
      { id: "g1", severity: "gap" as const },
    ];

    const onPublic = filterPlannedForVisibility(items, { isPrivate: false });
    expect(onPublic.allowed.map((item) => item.id)).toEqual(["b1", "g1"]);
    expect(onPublic.skippedSecurity.map((item) => item.id)).toEqual(["s1"]);

    const onPrivate = filterPlannedForVisibility(items, { isPrivate: true });
    expect(onPrivate.allowed.map((item) => item.id)).toEqual(["s1", "b1", "g1"]);
    expect(onPrivate.skippedSecurity).toEqual([]);
  });

  it("does not describe workflow artifacts or backlog sync as private or unpublished", () => {
    const docsSite = read(".github/workflows/docs-site.yml");
    const agentWorkflow = read("docs/guides/agent-workflow.md");
    const arReadme = read("docs/ar/README.md");

    expect(docsSite).not.toMatch(/private artifact/i);
    expect(docsSite).not.toMatch(/never published.*known weakness/i);
    expect(agentWorkflow).not.toMatch(/private workflow artifact/i);
    expect(agentWorkflow).not.toMatch(/backlog-sync\.yml` runs it on main/i);
    expect(arReadme).not.toContain("من غير أي نشر عام");
  });
});
