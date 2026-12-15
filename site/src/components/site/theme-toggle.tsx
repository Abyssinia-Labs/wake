import { Laptop, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { type Appearance, appearance, palette } from "@/lib/appearance";

/** Starlight's own key and values ('' for auto), so its provider applies the choice on load. */
const KEY = "starlight-theme";
const CHANGE = "wake-appearance";
let current: Appearance | undefined;

/** Light or dark: shadcn's mode toggle, a ghost icon button opening a dropdown menu. */
export function ThemeToggle(): React.JSX.Element {
  const [theme, setTheme] = useState<Appearance>("auto");

  useEffect(() => {
    try {
      current ??= appearance(localStorage.getItem(KEY));
    } catch {
      current = "auto";
    }
    const query = matchMedia("(prefers-color-scheme: light)");
    const follow = (): void => {
      const choice = current ?? "auto";
      setTheme(choice);
      document.documentElement.dataset.theme = palette(choice, query.matches);
    };
    follow();
    // The mobile menu and desktop header are separate React islands.
    window.addEventListener(CHANGE, follow);
    query.addEventListener("change", follow);
    return () => {
      window.removeEventListener(CHANGE, follow);
      query.removeEventListener("change", follow);
    };
  }, []);

  const pick = (value: string): void => {
    current = appearance(value);
    window.dispatchEvent(new Event(CHANGE));
    try {
      localStorage.setItem(KEY, current === "auto" ? "" : current);
    } catch {
      // Site storage may be disabled. Keep the selection for this page.
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Light or dark"
          className="text-muted-foreground"
        >
          <Sun className="dark:hidden" />
          <Moon className="hidden dark:block" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={theme} onValueChange={pick}>
          <DropdownMenuRadioItem value="light">
            <Sun />
            Light
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <Moon />
            Dark
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="auto">
            <Laptop />
            System
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
