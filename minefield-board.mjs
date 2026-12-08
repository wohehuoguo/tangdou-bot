import { randomInt } from "node:crypto";

const levels = [
  ["简单", 8, 10, [10, 15, 31, 37, 38, 43, 45, 56, 58, 61]],
  ["普通", 10, 16, [4, 9, 13, 27, 41, 42, 56, 60, 63, 65, 66, 67, 72, 78, 83, 88]],
  ["困难", 12, 28, [1, 7, 21, 25, 32, 35, 37, 38, 46, 51, 61, 69, 70, 75, 79, 91, 96, 100, 105, 112, 114, 118, 119, 120, 121, 128, 134, 140]],
];

function neighbors(index, size) {
  const col = index % size;
  const row = Math.floor(index / size);
  const result = [];
  for (let y = Math.max(row - 1, 0); y <= Math.min(row + 1, size - 1); y++) {
    for (let x = Math.max(col - 1, 0); x <= Math.min(col + 1, size - 1); x++) {
      if (x !== col || y !== row) result.push(y * size + x);
    }
  }
  return result;
}

export const minefieldRules = new Map(levels.map(([name, size, mines, fallback]) => [name, {
  name, size, mines, fallback,
  columns: "ABCDEFGHIJKL".slice(0, size),
  neighbors: Array.from({ length: size ** 2 }, (_, index) => neighbors(index, size)),
  start: (Math.ceil(size / 2) - 1) * (size + 1),
}]));

function randomMines(rules) {
  const safe = new Set([rules.start, ...rules.neighbors[rules.start]]);
  const available = rules.neighbors.map((_, index) => index).filter((index) => !safe.has(index));
  return Array.from({ length: rules.mines }, () => available.splice(randomInt(available.length), 1)[0]);
}

function clueCounts(rules, mines) {
  return rules.neighbors.map((adjacent) => adjacent.filter((index) => mines.has(index)).length);
}

function openArea(rules, clues, opened, flags, initial) {
  const pending = [...initial];
  while (pending.length) {
    const index = pending.pop();
    if (opened.has(index) || flags.has(index)) continue;
    opened.add(index);
    if (!clues[index]) pending.push(...rules.neighbors[index]);
  }
}

function boundary(rules, clues, opened, flags) {
  return [...opened].flatMap((index) => {
    const adjacent = rules.neighbors[index];
    const hidden = adjacent.filter((cell) => !opened.has(cell) && !flags.has(cell));
    const mines = clues[index] - adjacent.filter((cell) => flags.has(cell)).length;
    return hidden.length ? [{ hidden, mines }] : [];
  });
}

function deducibleOpening(rules, clues, start) {
  const opened = new Set(start);
  const flags = new Set();
  const safeTotal = rules.neighbors.length - rules.mines;
  if (opened.size === safeTotal || !boundary(rules, clues, opened, flags).some(({ hidden, mines }) => mines === hidden.length)) {
    return false;
  }

  while (opened.size < safeTotal) {
    const known = opened.size + flags.size;
    const safe = new Set();
    function infer(hidden, mines) {
      if (!mines) hidden.forEach((cell) => safe.add(cell));
      if (mines === hidden.length) hidden.forEach((cell) => flags.add(cell));
    }
    const zones = boundary(rules, clues, opened, flags);
    if (flags.size === rules.mines) {
      infer(rules.neighbors.map((_, index) => index).filter((index) => !opened.has(index) && !flags.has(index)), 0);
    } else {
      for (const { hidden, mines } of zones) infer(hidden, mines);
      if (!safe.size && opened.size + flags.size === known) {
        // A clue's unknown neighbors can be a subset of another clue's neighbors.
        for (const inner of zones) {
          for (const outer of zones) {
            if (inner.hidden.length >= outer.hidden.length || !inner.hidden.every((cell) => outer.hidden.includes(cell))) continue;
            infer(outer.hidden.filter((cell) => !inner.hidden.includes(cell)), outer.mines - inner.mines);
          }
        }
      }
    }
    openArea(rules, clues, opened, flags, safe);
    if (opened.size + flags.size === known) return false;
  }
  return true;
}

export function createMinefield(rules) {
  function tryLayout(mines) {
    const clues = clueCounts(rules, new Set(mines));
    const opened = new Set();
    openArea(rules, clues, opened, new Set(), [rules.start]);
    return deducibleOpening(rules, clues, opened)
      ? { difficulty: rules.name, mines, opened: [...opened], flags: [], hit: null } : null;
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    const game = tryLayout(randomMines(rules));
    if (game) return game;
  }
  const fallback = tryLayout([...rules.fallback]);
  if (!fallback) throw new Error("invalid minefield fallback");
  return fallback;
}

export function minefieldClues(game, rules) {
  return clueCounts(rules, new Set(game.mines));
}

export function revealMinefield(game, rules, first) {
  const mines = new Set(game.mines);
  if (mines.has(first)) {
    game.hit = first;
    return;
  }
  const opened = new Set(game.opened);
  openArea(rules, clueCounts(rules, mines), opened, new Set(game.flags), [first]);
  game.opened = [...opened];
}
