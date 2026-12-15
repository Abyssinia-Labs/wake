export type Appearance = "light" | "dark" | "auto";

/** Starlight stores an empty string for System. */
export function appearance(value: unknown): Appearance {
  return value === "light" || value === "dark" ? value : "auto";
}

export function palette(choice: Appearance, systemIsLight: boolean): "light" | "dark" {
  if (choice !== "auto") return choice;
  return systemIsLight ? "light" : "dark";
}
