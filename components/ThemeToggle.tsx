"use client";

import { useEffect, useState } from "react";

export const THEME_KEY = "hookwell-theme";

type Theme = "light" | "dark";

function apply(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Private-mode browsers can refuse storage; the toggle still works for
    // this session, it just will not be remembered.
  }
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("dark");

  useEffect(() => {
    setTheme(document.documentElement.classList.contains("dark") ? "dark" : "light");
  }, []);

  return (
    <button
      type="button"
      onClick={() => {
        const next: Theme = theme === "dark" ? "light" : "dark";
        setTheme(next);
        apply(next);
      }}
      aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line text-muted transition-colors hover:border-[var(--color-signal-500)] hover:text-strong"
    >
      <span aria-hidden="true" className="font-mono text-xs">
        {theme === "dark" ? "☾" : "☀"}
      </span>
    </button>
  );
}

/**
 * Applied before first paint to stop a light flash on a dark-theme load.
 * Static string, no interpolation — safe to inline and CSP-hashable.
 */
export const themeBootstrapScript = `(function(){try{var s=localStorage.getItem("${THEME_KEY}");var d=s?s==="dark":!window.matchMedia("(prefers-color-scheme: light)").matches;if(d)document.documentElement.classList.add("dark");}catch(e){document.documentElement.classList.add("dark");}})();`;
