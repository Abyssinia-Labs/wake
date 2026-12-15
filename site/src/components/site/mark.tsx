import { cn } from "@/lib/utils";

type Props = { className?: string };

export function Logo({ className }: Props): React.JSX.Element {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <img className="size-8" alt="" src="/owl.svg" width={36} height={36} />
      <span className="wk-name">wakectl</span>
    </span>
  );
}

/** The GitHub demo shows the account's actual avatar. */
export function CaseMark({ className }: Props): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 32 32"
      shapeRendering="crispEdges"
      className={className}
    >
      <rect width="32" height="32" rx="7" fill="#f47a3e" shapeRendering="geometricPrecision" />
      <path
        fill="#1f2a1a"
        d="M4 4h2v2h-2zM26 4h2v2h-2zM4 6h4v2h-4zM24 6h4v2h-4zM4 8h24v2h-24zM4 10h2v2h-2zM26 10h2v2h-2zM4 12h2v2h-2zM8 12h4v2h-4zM20 12h4v2h-4zM26 12h2v2h-2zM4 14h2v2h-2zM8 14h4v2h-4zM14 14h4v2h-4zM20 14h4v2h-4zM26 14h2v2h-2zM4 16h2v2h-2zM14 16h4v2h-4zM26 16h2v2h-2zM4 18h6v2h-6zM22 18h6v2h-6zM4 20h24v2h-24zM4 22h2v2h-2zM8 22h16v2h-16zM26 22h2v2h-2zM4 24h24v2h-24zM8 26h4v2h-4zM20 26h4v2h-4z"
      />
    </svg>
  );
}
