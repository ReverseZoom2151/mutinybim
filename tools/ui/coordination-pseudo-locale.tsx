import { createRoot } from "react-dom/client";
import { useLayoutEffect } from "react";
import { DEFAULT_LINT_CONFIG } from "@permitzip/bim-lint";
import { MutinyThemeProvider } from "@permitzip/bim-ui";
import { CoordinationCoverage } from "../../packages/bim-editor/src/editor/coordination/CoordinationCoverage";
import type { CoordinationState } from "../../packages/bim-editor/src/editor/coordination/use-coordination";

const theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
const state: Extract<CoordinationState, { readonly status: "ready" }> = {
  status: "ready", modelId: "layout-fixture", revision: 12, open: [], accepted: [], unmatched: [],
  settings: DEFAULT_LINT_CONFIG, availableRuleCount: 3, linkedCount: 1,
  linkedNote: "One linked model was not available when the coordination check ran.",
  notAvailable: [{ rule: "fixture.missing", reason: "There was no readable ceiling geometry for this check." }],
};

// Test-only expansion. The real strings, theme and controls are still authored by the component.
function expand(text: string): string {
  const vowels: Readonly<Record<string, string>> = { a: "áá", e: "éé", i: "íí", o: "óó", u: "úú" };
  return `⟦${text.trim().replace(/[aeiou]/g, (c) => vowels[c] ?? c)} ··· ⟧`;
}

function Fixture() {
  useLayoutEffect(() => {
    const pane = document.querySelector<HTMLElement>("[data-testid=coordination-coverage]");
    const action = pane?.querySelector("button");
    const details = pane?.querySelector("details");
    const themeNode = pane?.closest("[data-mutiny-scheme]");
    if (!pane || !action || !details || themeNode?.getAttribute("data-mutiny-scheme") !== theme) return;
    details.open = true;
    const allText = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
    for (let node = allText.nextNode(); node; node = allText.nextNode()) {
      if (node.textContent?.trim()) node.textContent = expand(node.textContent);
    }
    action.focus();
    action.scrollIntoView({ block: "nearest" });
    const button = action.getBoundingClientRect();
    const panel = pane.getBoundingClientRect();
    const fits = pane.scrollWidth <= pane.clientWidth + 1 &&
      button.left >= panel.left && button.right <= panel.right &&
      button.bottom <= window.innerHeight && document.activeElement === action && !action.disabled;
    document.documentElement.dataset.layoutProof = fits ? `pass-${theme}` : `overflow-${theme}`;
  }, []);
  return <MutinyThemeProvider colorScheme={theme}><div className="w-[240px]"><CoordinationCoverage state={state} current={state} /></div></MutinyThemeProvider>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
