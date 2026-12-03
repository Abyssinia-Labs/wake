// What a shell line that starts one of Wake's run tools may look like (the
// PR 68 review, item 3). Claude Code runs an allowed `wakectl …` line
// outside the sandbox, and the shell around it with it: `--title "$(head
// ~/.ssh/id_ed25519)"`, `< ~/.aws/credentials` or `X=y wakectl` would read
// or set what the sandbox keeps from the run. So a line that starts a run
// tool must be that tool alone, with plain words, quoted text that expands
// nothing, and at most one here-document whose delimiter is quoted, so its
// body is taken as written. Claude Code asks Wake through a PreToolUse hook
// (`wakectl hook bash`) before it runs any shell line.

/** A run tool started anywhere in the line: at its start, after ; & | ( or `, or after VAR=value. */
const STARTS_TOOL =
  /(^|[;&|(`\n]|\$\()\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:\S*\/)?(?:wakectl|wake)(?=\s|$)/;

const PLAIN = /[A-Za-z0-9._/:#=,@+%~-]/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

type Word = { text: string; heredoc?: string };

/** The line's words, or null when it holds anything the shell would expand or act on. */
function words(line: string): Word[] | null {
  const out: Word[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === " " || line[i] === "\t") {
      i++;
      continue;
    }
    if (line.startsWith("<<", i)) {
      // A here-document whose delimiter is quoted, so its body expands nothing.
      const rest = line.slice(i + 2).replace(/^-/, "");
      const quoted = rest.match(/^'([^']*)'\s*$/) ?? rest.match(/^"([^"]*)"\s*$/);
      if (!quoted?.[1] || !NAME.test(quoted[1])) return null;
      out.push({ text: "", heredoc: quoted[1] });
      return out;
    }
    let text = "";
    while (i < line.length && line[i] !== " " && line[i] !== "\t") {
      const c = line[i] ?? "";
      if (c === "'" || c === '"') {
        const close = line.indexOf(c, i + 1);
        if (close === -1) return null;
        const inner = line.slice(i + 1, close);
        if (c === '"' && /[$`\\!]/.test(inner)) return null;
        text += inner;
        i = close + 1;
      } else if (PLAIN.test(c)) {
        text += c;
        i++;
      } else {
        return null;
      }
    }
    out.push({ text });
  }
  return out;
}

export const RUN_LINE_RULE =
  "Run Wake's run tools as a line of their own: no $, backquotes, redirections, pipes, ; or &&, and no VAR=value in front. A body goes in with --body-file <a file in the worktree>, or --body-file - and a quoted here-document (<<'EOF').";

/** Why the line may not run, or null when it starts no run tool or is one done right. */
export function refuseRunLine(command: string): string | null {
  if (!STARTS_TOOL.test(command)) return null;
  const [first = "", ...rest] = command.split("\n");
  const parsed = words(first);
  const program = parsed?.[0];
  if (
    !parsed ||
    program?.heredoc !== undefined ||
    (program?.text !== "wakectl" && program?.text !== "wake")
  ) {
    return RUN_LINE_RULE;
  }
  const delimiter = parsed.at(-1)?.heredoc;
  if (delimiter === undefined) return rest.join("").trim() === "" ? null : RUN_LINE_RULE;
  // The body as written, then the delimiter alone, then nothing.
  const end = rest.findIndex((line) => line === delimiter);
  if (
    end === -1 ||
    rest
      .slice(end + 1)
      .join("")
      .trim() !== ""
  )
    return RUN_LINE_RULE;
  return null;
}
