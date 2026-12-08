import { changeChat, chatState, memberKey } from "./state.mjs";
import { createMinefield, minefieldClues, minefieldRules, revealMinefield } from "./minefield-board.mjs";

const instructions = [
  "翻开 B3 C4  连续翻格",
  "标记 B3  插旗或取消",
  "扫雷 简单 / 普通 / 困难  选难度",
  "扫雷 重开  开新局",
];

const won = (game, rules) => game.opened.length === rules.size ** 2 - rules.mines;
const finished = (game, rules) => game.hit !== null || won(game, rules);
const sharedKey = "shared";
export const minefieldActions = new Map([["翻开", "翻开"], ["翻格", "翻开"], ["标记", "标记"], ["插旗", "标记"], ["标雷", "标记"]]);
const moveTokenPattern = new RegExp(`(${[...minefieldActions.keys()].join("|")})|([A-Z])\\s*(\\d{1,2})(?!\\d)`, "g");

function groupMinefield(games) {
  if (games?.[sharedKey]) return games[sharedKey];
  let chosen;
  let bestProgress = -Infinity;
  let alreadyPlaying = false;
  for (const [key, game] of Object.entries(games ?? {})) {
    const rules = minefieldRules.get(game?.difficulty);
    if (!key.startsWith("member:") || !rules) continue;
    const opening = { mines: game.mines, opened: [], flags: [], hit: null };
    revealMinefield(opening, rules, rules.start);
    const progress = game.opened.length - opening.opened.length + game.flags.length;
    const playing = !finished(game, rules);
    if ((playing && !alreadyPlaying) || (playing === alreadyPlaying && progress > bestProgress)) {
      chosen = game;
      bestProgress = progress;
      alreadyPlaying = playing;
    }
  }
  return chosen;
}

function parseMoves(input, requireAction = false) {
  const separators = /^[\s,、;]*$/;
  const tokens = [];
  let end = 0;
  for (const match of input.matchAll(moveTokenPattern)) {
    const [token, verb, col, row] = match;
    if (!separators.test(input.slice(end, match.index))) return null;
    end = match.index + token.length;
    tokens.push(verb ? { verb } : { col, row: Number(row), coordinate: col + row });
  }
  if (!tokens.length || !separators.test(input.slice(end))) return null;

  const moves = [];
  const makeMove = (cell, verb) => ({ ...cell, flag: minefieldActions.get(verb) === "标记" });
  if (!tokens[0].verb && tokens.at(-1).verb) {
    let cells = [];
    for (const token of tokens) {
      if (!token.verb) {
        cells.push(token);
        continue;
      }
      if (!cells.length) return null;
      moves.push(...cells.map((cell) => makeMove(cell, token.verb)));
      cells = [];
    }
    return moves;
  }

  let action = requireAction ? null : "翻开";
  let needsCell = false;
  for (const token of tokens) {
    const { verb } = token;
    if (verb) {
      if (needsCell) return null;
      action = verb;
      needsCell = true;
    } else {
      if (!action) return null;
      moves.push(makeMove(token, action));
      needsCell = false;
    }
  }
  return moves.length && !needsCell ? moves : null;
}

const normalizeInput = (text) => text.normalize("NFKC").trim().toUpperCase();

export function minefieldShortcut(text, settings, scope, userId) {
  if (!userId || !settings?.minefield) return null;
  const input = normalizeInput(text).replace(/^\/\s*/, "");
  if (input.length > 300 || !parseMoves(input, true)) return null;
  const existing = scope === "group" ? groupMinefield(settings.minefield) : settings.minefield[memberKey({ userId })];
  return existing ? { command: "扫雷", args: [input] } : null;
}

function boardReply(game, rules, notice, turnDetails = []) {
  const { columns, size, mines: mineCount } = rules;
  const mines = new Set(game.mines);
  const flags = new Set(game.flags);
  const opened = new Set(game.opened);
  const clues = minefieldClues(game, rules);
  const victory = won(game, rules);
  const lost = game.hit !== null;
  const result = lost ? "踩到雷了" : victory ? "扫雷成功" : "进行中";
  const grid = Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, col) => {
    const index = row * size + col;
    if (index === game.hit) return { kind: "hit" };
    if (mines.has(index) && (lost || victory)) return { kind: victory || flags.has(index) ? "flag" : "mine" };
    if (flags.has(index)) return { kind: lost ? "wrong" : "flag" };
    if (!opened.has(index)) return { kind: "covered" };
    return { kind: "open", count: clues[index] };
  }));
  const progress = `已翻开 ${opened.size}/${size ** 2 - mineCount}`;
  const flagged = `旗帜 ${victory ? mineCount : flags.size}/${mineCount}`;
  const caption = notice ?? (lost || victory ? "发「扫雷 重开」开始下一局" : "数字表示周围八格的雷数");
  const symbols = { covered: "■", flag: "▲", wrong: "×", mine: "●", hit: "✹" };
  return {
    text: [`【扫雷】${rules.name} · ${result} · ${progress} · ${flagged}`, caption, `   ${[...columns].join(" ")}`,
      ...turnDetails,
      ...grid.map((row, index) => `${index + 1} ${row.map(({ kind, count }) => symbols[kind] ?? (count || "·")).join(" ")}`),
      ...instructions].join("\n"),
    card: { type: "扫雷", difficulty: rules.name, columns, grid, result, progress, flagged, caption, instructions, lost, victory },
  };
}

function applyMove(game, rules, { flag, col, row, coordinate }) {
  const cell = (row - 1) * rules.size + rules.columns.indexOf(col);
  if (game.opened.includes(cell)) return { skipped: true, notice: `${coordinate} 已经翻开` };
  const flagIndex = game.flags.indexOf(cell);
  if (flag) {
    if (flagIndex !== -1) {
      game.flags.splice(flagIndex, 1);
      return { notice: `已取消 ${coordinate} 的旗帜` };
    }
    if (game.flags.length >= rules.mines) return { skipped: true, notice: "旗帜已用完，先取消一个标记" };
    game.flags.push(cell);
    return { notice: `已在 ${coordinate} 插旗` };
  }
  if (flagIndex !== -1) return { skipped: true, notice: `${coordinate} 已插旗，先发「标记 ${coordinate}」取消` };
  revealMinefield(game, rules, cell);
  if (game.hit !== null) return { notice: `踩中 ${coordinate} 的雷，发「扫雷 重开」继续` };
  if (won(game, rules)) return { notice: `已翻开 ${coordinate}，发「扫雷 重开」再来一局` };
  return { notice: `已翻开 ${coordinate}` };
}

export function playMinefield(_command, args, context) {
  const input = normalizeInput(args.join(" "));
  const restart = input.match(/^重开(?:\s*(简单|普通|困难))?$/);
  const selected = minefieldRules.get(restart?.[1] ?? input.replace(/^难度\s*/, ""));
  const moves = parseMoves(input);
  if (input && !restart && !selected && !moves) return `扫雷用法\n${instructions.join("\n")}`;
  const shared = context?.scope === "group";
  const key = context?.userId ? (shared ? sharedKey : memberKey(context)) : null;
  const games = key ? chatState(context).minefield : undefined;
  const stored = shared ? groupMinefield(games) : games?.[key];
  const existing = minefieldRules.has(stored?.difficulty) ? stored : undefined;
  const previousRules = minefieldRules.get(existing?.difficulty);
  const completed = existing && finished(existing, previousRules);
  const locked = shared && existing && !completed && !restart && selected && selected.name !== existing.difficulty;
  const rules = (locked ? previousRules : selected) ?? previousRules ?? minefieldRules.get("简单");
  if (moves?.some(({ col, row }) => !rules.columns.includes(col) || row < 1 || row > rules.size)) {
    return `${rules.name}棋盘的坐标范围是 A1–${rules.columns.at(-1)}${rules.size}。`;
  }
  if (moves && !key) return "请在 QQ 群聊或私聊中操作棋盘。";

  const newRound = restart || !existing || rules.name !== existing.difficulty || (shared && selected && completed);
  const game = newRound ? createMinefield(rules) : structuredClone(existing);
  const migrate = shared && existing && !games?.[sharedKey];
  const save = () => changeChat(context, (chat) => { (chat.minefield ??= {})[key] = game; });
  if (newRound) {
    if (key) save();
    return boardReply(game, rules, "已翻开安全区域，数字表示周围八格的雷数");
  }
  if (!moves || finished(game, rules)) {
    if (migrate) save();
    const notice = locked ? `本群正在玩${rules.name}局，发「扫雷 重开 ${selected.name}」换难度` : undefined;
    return boardReply(game, rules, notice);
  }

  const turns = [];
  for (const move of moves) {
    turns.push(applyMove(game, rules, move));
    if (finished(game, rules)) break;
  }
  const skipped = turns.filter(({ skipped }) => skipped).length;
  const executed = turns.length - skipped;
  if (executed || migrate) save();
  if (moves.length === 1) return boardReply(game, rules, turns[0].notice);
  const remaining = moves.length - turns.length;
  const summary = [`已执行 ${executed} 步`, skipped && `跳过 ${skipped} 步`, remaining && `本局结束，余 ${remaining} 步未执行`]
    .filter(Boolean).join(" · ");
  return boardReply(game, rules, summary, turns.flatMap(({ skipped, notice }) => skipped && notice ? [notice] : []));
}
