// What a shell line that starts one of Wake's run tools may look like (the
// PR 68 review, item 3). Claude Code runs an allowed `wakectl …` line
// outside the sandbox, and the shell around it with it: `--title "$(head
// ~/.ssh/id_ed25519)"`, `< ~/.aws/credentials` or `X=y wakectl` would read
// or set what the sandbox keeps from the run. So a line that starts a run
// tool must be that tool alone, named plainly, with plain words and quoted
// text that expands nothing. No here-document either: Claude Code keeps
// such a line in the sandbox, where the run tools can't work (round 2).
// Claude Code asks Wake through a PreToolUse hook (`wakectl hook bash`)
// before it runs any shell line.

/** Words that start the command after them: `env wakectl`, `command wakectl`, `if wakectl`. */
const PREFIXES =
  "then|do|else|elif|if|while|until|env|command|exec|nohup|time|builtin|xargs|sudo|nice|eval";

/**
 * A run tool in command position anywhere in the line, once quotes and
 * backslashes are taken out (`"wakectl"`, `\wakectl` and `wake''ctl` are all
 * wakectl to the shell): at the start, after ; & | ( { ` or $(, after a
 * VAR=value or a flag, or after a word that runs the next one.
 */
const STARTS_TOOL = new RegExp(
  `(^|[;&|({\`\\n]|\\$\\(|\\b(?:${PREFIXES})\\s)\\s*(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+|-\\S+\\s+)*(?:\\S*/)?wake(?:ctl)?(?=\\s|$|[;&|)}])`,
  "m",
);

const PLAIN = /[A-Za-z0-9._/:#=,@+%~-]/;

/** The line's words, or null when it holds anything the shell would expand or act on. */
function words(line: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === " " || line[i] === "\t") {
      i++;
      continue;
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
    out.push(text);
  }
  return out;
}

export const RUN_LINE_RULE =
  "Run Wake's run tools as a line of their own, named plainly: no $, backquotes, redirections, here-documents, pipes, ; or &&, no VAR=value or env in front. A body goes in with --body <text>, or --body-file <a file in the worktree's top folder>.";

/** Why the line may not run, or null when it starts no run tool or is one done right. */
export function refuseRunLine(command: string): string | null {
  if (!STARTS_TOOL.test(command.replace(/['"\\]/g, ""))) return null;
  // One line, the program named as written, unquoted, then plain words.
  if (command.trim().includes("\n") || !/^\s*(wakectl|wake)\s/.test(`${command} `)) {
    return RUN_LINE_RULE;
  }
  return words(command.trim()) === null ? RUN_LINE_RULE : null;
}
