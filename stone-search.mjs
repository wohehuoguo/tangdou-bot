import { professionFor } from "./professions.mjs";

const attributeTerms = new Map([
  [/根骨$/, "根骨"], [/元气$/, "元气"], [/力道$/, "力道"], [/身法$/, "身法"], [/体质$/, "体质"],
  [/会心$/, "会心", "会", "会心等级"], [/会心效果$/, "会心效果", "会效"],
  [/内功会心$/, "内功会心", "内会"], [/外功会心$/, "外功会心", "外会"],
  [/无双$/, "无双", "无", "无双等级"], [/破防$/, "破防", "破"], [/破招$/, "破招", "招"],
  [/加速$/, "加速", "速", "加速等级"], [/治疗成效$/, "治疗成效", "疗效", "治疗"],
  [/内功攻击$/, "内功攻击", "内攻"], [/外功攻击$/, "外功攻击", "外攻"],
  [/御劲$/, "御劲"], [/化劲$/, "化劲"], [/闪避$/, "闪避"], [/招架$/, "招架"], [/拆招$/, "拆招"],
  [/内功防御$/, "内功防御", "内防"], [/外功防御$/, "外功防御", "外防"],
].flatMap(([pattern, ...aliases]) => aliases.map((alias) => [alias, pattern])));

const slotTerms = new Map([
  ["主武器", "武器", "主武"], ["投掷", "暗器"], ["戒指", "戒"], ["项链", "项圈"], ["腰坠", "挂坠"],
  ["帽子", "帽", "头"], ["上衣", "衣服", "衣"], ["下装", "裤子", "裤", "下裳"], ["鞋子", "鞋"],
  ["护腕", "护手"], ["腰带", "腰"], ["琴"], ["笔类", "笔"], ["棍类", "棍"], ["长兵", "枪"],
  ["短兵类", "短兵"], ["双兵类", "双剑"], ["虫笛类", "笛"], ["千机匣", "弩"], ["棒"],
  ["弯刀", "双刀"], ["盾刀", "刀盾"], ["傲霜刀"], ["伞"], ["链刃"], ["魂灯"], ["百草卷"],
  ["横刀"], ["弓箭", "弓"], ["折扇", "扇"], ["牵丝轮"],
].flatMap(([slot, ...aliases]) => [slot, ...aliases].map((alias) => [alias, slot])));

function termFor(token) {
  const attribute = attributeTerms.get(token);
  if (attribute) return { attribute };
  const slot = slotTerms.get(token);
  if (slot) return { slot };
  const profession = professionFor(token);
  return profession ? { profession } : undefined;
}

export function parseStoneEquipmentQuery(query) {
  let rest = query.replace(/[\s+＋、,，/／]/g, "");
  const terms = [];
  while (rest) {
    let end = rest.length;
    let term;
    while (end && !(term = termFor(rest.slice(0, end)))) end--;
    if (!term) return undefined;
    terms.push(term);
    rest = rest.slice(end);
  }
  return terms.length ? terms : undefined;
}

function matchesProfession(item, profession) {
  if (item.recommendedKungfu?.length) {
    const jobs = profession.jobs ?? [profession];
    return jobs.some(({ id }) => item.recommendedKungfu.includes(id));
  }
  if (profession.jobs) return professionFor(item.school)?.school === profession.school;
  return professionFor(item.school)?.id === profession.id
    || (typeof item.recommendation === "string" && item.recommendation.includes(profession.kungfu));
}

export function matchesStoneEquipment(item, terms) {
  if (!item.equipment) return false;
  return terms.every(({ slot, attribute, profession }) => {
    if (attribute) return item.equipment.stats.some(({ label }) => attribute.test(label));
    if (slot === "主武器") return item.id.startsWith("6_") && item.category !== "投掷";
    if (slot) return item.category === slot;
    return matchesProfession(item, profession);
  });
}
