/**
 * 主题：沿用旧版深色调色板。
 *
 * **不要**把红绿映射到 antd 的 colorSuccess / colorError —— 这个领域红色是**涨**。
 * 涨跌色只用于图表和读数面板（`.tone-up` / `.tone-down`）。
 */

import { theme, type ThemeConfig } from "antd";

export const darkTheme: ThemeConfig = {
  algorithm: theme.darkAlgorithm,
  token: {
    colorPrimary: "#f59e0b",
    colorInfo: "#7dd3fc",
    colorBgLayout: "#0f172a",
    colorBgContainer: "#151f33",
    colorBgElevated: "#1b2940",
    colorBorder: "#2b3a52",
    colorBorderSecondary: "#223047",
    colorText: "#f8fafc",
    colorTextSecondary: "#a7b4c7",
    colorTextTertiary: "#77869c",
    borderRadius: 8,
    fontSize: 14,
    fontFamily: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif",
  },
  components: {
    Card: { colorBorderSecondary: "#2b3a52" },
    Slider: { trackBg: "#f59e0b", trackHoverBg: "#fbbf24" },
  },
};
