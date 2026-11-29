/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { ChartStyle, type ChartConfig } from "./chart";

describe("ChartStyle CSS sanitization", () => {
  it("renders standard hex, CSS variable, nested hsl(var(...)), and color-mix theme colors", () => {
    const config: ChartConfig = {
      food: { label: "Food", color: "#22c55e" },
      housing: { label: "Housing", color: "hsl(var(--chart-1))" },
      savings: { label: "Savings", color: "rgb(var(--primary) / 0.5)" },
      accent: { label: "Accent", color: "var(--accent, #ffffff)" },
      blended: {
        label: "Blended",
        theme: {
          light: "color-mix(in oklch, var(--chart-2) 80%, transparent)",
          dark: "oklch(var(--chart-3))",
        },
      },
    };

    const { container } = render(<ChartStyle id="chart-monthly" config={config} />);
    const style = container.querySelector("style");
    expect(style).not.toBeNull();
    const css = style?.textContent ?? "";
    expect(css).toContain("[data-chart=chart-monthly]");
    expect(css).toContain("--color-food: #22c55e;");
    expect(css).toContain("--color-housing: hsl(var(--chart-1));");
    expect(css).toContain("--color-savings: rgb(var(--primary) / 0.5);");
    expect(css).toContain("--color-accent: var(--accent, #ffffff);");
    expect(css).toContain(
      "--color-blended: color-mix(in oklch, var(--chart-2) 80%, transparent);",
    );
    expect(css).toContain("--color-blended: oklch(var(--chart-3));");
  });

  it("drops CSS/HTML injection payloads in colors, keys, and chart ids", () => {
    const maliciousConfig: ChartConfig = {
      valid: { label: "Valid", color: "#112233" },
      injectedColor: {
        label: "BadColor",
        color: "red; } body { background: url(https://evil.example/x); }",
      },
      scriptBreakout: {
        label: "XSS",
        color: "</style><script>alert(1)</script>",
      },
      "bad]key{color:red": {
        label: "BadKey",
        color: "#00ff00",
      },
    };

    const { container } = render(<ChartStyle id="chart-safe" config={maliciousConfig} />);
    const css = container.querySelector("style")?.textContent ?? "";
    expect(css).toContain("--color-valid: #112233;");
    expect(css).not.toContain("evil.example");
    expect(css).not.toContain("<script>");
    expect(css).not.toContain("bad]key");

    const { container: badIdContainer } = render(
      <ChartStyle id="chart-1]{}body{display:none}" config={{ a: { color: "#fff" } }} />,
    );
    expect(badIdContainer.querySelector("style")).toBeNull();
  });
});
