export const REFERENCE_INDEX_LIMIT = 7000;

/** Keep every lookup key. Spend the remaining space on whole titles in catalog
 * order. Full titles and source stay available through search and example lookup. */
export function withExampleTitles<T extends { examples: string[] }>(
  index: T, titles: readonly string[], limit = REFERENCE_INDEX_LIMIT,
  compactHints?: (index: T) => T,
): T {
  let space = limit - 1 - JSON.stringify(index).length;
  // A growing catalog can fill the response before a single title is added.
  // Only then use shorter instructions, and remeasure the whole JSON payload.
  if (space < 0 && compactHints) {
    index = compactHints(index);
    space = limit - 1 - JSON.stringify(index).length;
  }
  const examples = index.examples.map((name, i) => {
    const title = titles[i];
    if (!title || name.replaceAll("-", " ").toLowerCase() === title.toLowerCase()) return name;
    // Count escaped quotes, newlines and backslashes as sent over MCP.
    const extra = JSON.stringify(title).length; // two JSON quotes replaced by ": "
    if (extra > space) return name;
    space -= extra;
    return `${name}: ${title}`;
  });
  return { ...index, examples };
}

/** A task can itself be a topic. Use the shorter phrase only when the full title
 * repeats its words in order, and the real topic resolver returns that recipe.
 * Keep distinct descriptions and single-word categories. */
export function compactTaskHints<T extends { tasks: Record<string, string> }>(
  index: T, resolvesTo: (task: string) => string | undefined, limit = REFERENCE_INDEX_LIMIT,
): T {
  let needed = JSON.stringify(index).length - limit + 1;
  if (needed <= 0) return index;
  const tasks = { ...index.tasks };
  const hints = Object.entries(tasks).map(([task, name]) => ({
    task, name, saving: JSON.stringify(name).length - JSON.stringify(task).length,
  })).sort((a, b) => b.saving - a.saving);
  for (const { task, name, saving } of hints) {
    if (needed <= 0 || saving <= 0) break;
    const words = task.toLowerCase().split(/\s+/);
    if (words.length < 2) continue;
    const title = name.toLowerCase();
    let from = 0;
    const repeated = words.every((word) => {
      const at = title.indexOf(word, from);
      from = at + word.length;
      return at >= 0;
    });
    if (!repeated || resolvesTo(task) !== name) continue;
    tasks[task] = task;
    needed -= saving;
  }
  return { ...index, tasks };
}
