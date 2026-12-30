// Work that must not overlap, one after the other by name: two runs on one
// branch would share a worktree, and each would commit over the other's
// work; two writers of one file would lose one's change.
type InTurn = <T>(key: string, work: () => Promise<T>) => Promise<T>;

/** Turns of its own, which nothing else in the process waits for. */
export function ownTurns(): InTurn {
  const turns = new Map<string, Promise<unknown>>();
  return async (key, work) => {
    const before = turns.get(key) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(work);
    turns.set(key, mine);
    try {
      return await mine;
    } finally {
      if (turns.get(key) === mine) turns.delete(key);
    }
  };
}

export const oneAtATime: InTurn = ownTurns();
