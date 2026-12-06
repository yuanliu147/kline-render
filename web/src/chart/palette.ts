/**
 * 均线配色 —— 深色底上与红绿蜡烛能区分开的循环色板。
 *
 * 顺序固定：图例、图上 MA 线、读数面板的小圆点都用同一个 maColor(index)，
 * 保证「颜色 ↔ 周期」的对应关系在任何地方都一致。
 *
 * 取「白、黄、品红、蓝」这四个色相/明度都拉开的颜色（同花顺等终端也常用
 * 白黄紫蓝标 MA5/10/20/60）。之前的青/蓝/紫都是冷色且明度接近，细线叠在
 * 一起很难分辨。黄避开缠论笔/中枢的琥珀色（偏橙），品红避开蜡烛红。
 */

export const MA_PALETTE = ["#f8fafc", "#fde047", "#e879f9", "#60a5fa", "#22d3ee", "#f472b6"] as const;

export function maColor(index: number): string {
  const size = MA_PALETTE.length;
  return MA_PALETTE[((index % size) + size) % size] ?? MA_PALETTE[0];
}
