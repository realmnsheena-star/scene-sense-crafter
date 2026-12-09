import {
  formatDateKey,
  getAverageDailySales,
  getDaysLeft,
  getForecastDailyDemand,
  getReorderQuantity,
  getStockStatus,
  type Product,
  type Sale,
  type StockStatus,
} from "@/lib/smartstock";

export type ChatRowDraft = {
  date: string;
  product: string;
  qty_sold: string;
  current_stock: string;
  category: string;
  unit_price: string;
};

export type ProductInsight = {
  product: Product;
  average: number;
  daysLeft: number;
  status: StockStatus;
  reorderQuantity: number;
  cost: number;
};

export function getProductInsight(
  product: Product,
  sales: Sale[],
  threshold: number,
  asOf = formatDateKey(new Date()),
): ProductInsight {
  const average = getAverageDailySales(product.id, sales, asOf);
  const daysLeft = getDaysLeft(product.stock, average);
  const status = getStockStatus(daysLeft, threshold);
  const forecast = Array.from({ length: 30 }, (_, index) => {
    const date = new Date(`${asOf}T12:00:00`);
    date.setDate(date.getDate() + index + 1);
    return getForecastDailyDemand("smart", product.id, sales, formatDateKey(date), asOf);
  }).reduce((sum, quantity) => sum + quantity, 0);
  const reorderQuantity = getReorderQuantity(forecast, product.stock);
  return { product, average, daysLeft, status, reorderQuantity, cost: reorderQuantity * product.unitPrice };
}

function productSimilarity(query: string, name: string): number {
  const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const left = normalize(query);
  const right = normalize(name);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (right.includes(left) || left.includes(right)) return 0.9;
  const leftWords = new Set(left.split(/\s+/));
  const rightWords = new Set(right.split(/\s+/));
  const overlap = [...leftWords].filter((word) => rightWords.has(word)).length;
  return overlap / Math.max(leftWords.size, rightWords.size);
}

export function matchProductName(query: string, products: Product[], suggestions: string[] = []): string {
  const names = [...new Set([...products.map((product) => product.name), ...suggestions])];
  let bestName = query.trim();
  let bestScore = 0;
  for (const name of names) {
    const score = productSimilarity(query, name);
    if (score > bestScore) {
      bestScore = score;
      bestName = name;
    }
  }
  return bestScore >= 0.5 ? bestName : query.trim();
}

function money(value: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(value);
}

function describeStatus(status: StockStatus): string {
  if (status === "critical") return "red — reorder now";
  if (status === "warning") return "yellow — running low";
  return "green — healthy";
}

export function getInventoryAnswer(
  message: string,
  products: Product[],
  sales: Sale[],
  threshold: number,
): string | null {
  const query = message.toLowerCase().replace(/[?!]+/g, " ").trim();
  if (products.length === 0 || sales.length === 0) return null;
  const insights = products.map((product) => getProductInsight(product, sales, threshold));

  if (/\b(explain|how).*\bforecast|forecast.*\b(explain|work)|what.*forecast/.test(query)) {
    return "The basic forecast averages the last 14 days. The smart forecast uses each weekday’s pattern across the last 8 weeks. Days left = stock ÷ daily sales; reorder = 30-day forecast − stock. Red is under 7 days, yellow is under 14, and green is 14 days or more.";
  }

  if (/\b(best|top|fastest|most)\b.*\b(sell|selling|seller)|\b(slowest|least)\b.*\b(sell|selling|seller)/.test(query)) {
    const ordered = [...insights].sort((a, b) => a.average - b.average);
    const slowest = /\b(slowest|least)\b/.test(query);
    const result = slowest ? ordered[0] : ordered.at(-1);
    return result
      ? `${slowest ? "Slowest" : "Best-selling"}: ${result.product.name}, averaging ${result.average.toFixed(1)} units per day over the last 14 days.`
      : "There are no products to compare yet.";
  }

  if (/\b(total|overall|combined)\b.*\b(reorder|order)\b.*\b(cost|price|spend)|\b(reorder|order)\b.*\b(cost|price|spend)\b/.test(query)) {
    const reorderable = insights.filter((item) => item.status !== "healthy");
    const total = reorderable.reduce((sum, item) => sum + item.cost, 0);
    return `Estimated reorder cost for ${reorderable.length} products below the alert threshold: ${money(total)}.`;
  }

  if (/\b(healthy|green)\b/.test(query) || /\b(which|what)\b.*\b(products?)\b.*\b(well stocked|healthy)\b/.test(query)) {
    const healthy = insights.filter((item) => item.status === "healthy");
    return healthy.length > 0
      ? `Healthy products: ${healthy.map((item) => item.product.name).join(", ")}.`
      : "No products are currently in the healthy range.";
  }

  if (/\b(low|running low|red|yellow|reorder)\b/.test(query) || /\b(which|what)\b.*\b(products?)\b.*\b(low|attention)\b/.test(query)) {
    const low = insights.filter((item) => item.status !== "healthy");
    return low.length > 0
      ? `Products running low: ${low.map((item) => `${item.product.name} (${describeStatus(item.status)}, ${Number.isFinite(item.daysLeft) ? `${Math.floor(item.daysLeft)} days left` : "no recent sales"})`).join("; ")}.`
      : "No products are currently running low.";
  }

  if (/\b(reorder|order)\b/.test(query)) {
    const critical = insights.filter((item) => item.status === "critical");
    return critical.length > 0
      ? `Reorder now:\n${critical.map((item) => `${item.product.name}: ${item.reorderQuantity} units · ${money(item.cost)}`).join("\n")}`
      : "No products are in the red reorder-now range.";
  }

  const daysQuestion = query.match(/\bdays?\s+(?:left|remaining)\s+(?:for\s+)?(.+)$/)
    ?? query.match(/\bhow\s+many\s+days?\s+(?:left|remaining)\s+(?:for\s+)?(.+)$/);
  if (daysQuestion?.[1]) {
    const requested = daysQuestion[1].replace(/\b(product|item)\b/g, "").trim();
    const matchedName = matchProductName(requested, products);
    const selected = insights.find((item) => item.product.name === matchedName)
      ?? insights.find((item) => productSimilarity(requested, item.product.name) >= 0.5);
    if (!selected) return `I couldn’t find “${requested}” in the loaded products. Try a product name from your list.`;
    const days = Number.isFinite(selected.daysLeft) ? `${selected.daysLeft.toFixed(1)} days` : "unlimited, based on no recent sales";
    return `${selected.product.name}: average sales ${selected.average.toFixed(1)} units/day; ${days} left; ${describeStatus(selected.status)}; suggested reorder ${selected.reorderQuantity} units.`;
  }

  return null;
}

function extractOptional(text: string, key: "category" | "price"): string {
  const expression = key === "category"
    ? /\bcategory\s*(?:is|=|:)?\s*(.+?)(?=\s*,?\s*(?:unit\s+)?price\b|[,.]|$)/i
    : /\b(?:unit\s+)?price\s*(?:is|=|:)?\s*(\d+(?:\.\d+)?)/i;
  return text.match(expression)?.[1]?.trim() ?? "";
}

export function parseChatRowCommand(
  text: string,
  products: Product[],
  suggestions: string[] = [],
): ChatRowDraft | null {
  if (!/\badd\b/i.test(text) || !/\b(sold|stock)\b/i.test(text)) return null;
  const quantityMatch = text.match(/\badd\s+(\d+(?:\.\d+)?)\s*(?:units?)?\b/i);
  const productMatch = text.match(/\bof\s+(.+?)\s+sold\b/i)
    ?? text.match(/\badd\s+\d+(?:\.\d+)?\s+(?:units?\s+)?(.+?)(?=\s*,?\s*(?:sold|stock)\b|$)/i);
  const stockMatch = text.match(/\b(?:current\s+)?stock\s*(?:is|=|:)?\s*(\d+(?:\.\d+)?)/i);
  const dateMatch = text.match(/\bsold\s+(today|yesterday|\d{4}-\d{2}-\d{2})\b/i);
  let date = formatDateKey(new Date());
  if (dateMatch?.[1]?.toLowerCase() === "yesterday") {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    date = formatDateKey(yesterday);
  } else if (dateMatch?.[1] && dateMatch[1].toLowerCase() !== "today") {
    date = dateMatch[1];
  }
  const requestedName = productMatch?.[1]?.replace(/\s*,?\s*(?:category|unit\s+price|price)\b.*$/i, "").trim() ?? "";
  return {
    date,
    product: requestedName ? matchProductName(requestedName, products, suggestions) : "",
    qty_sold: quantityMatch?.[1] ?? "",
    current_stock: stockMatch?.[1] ?? "",
    category: extractOptional(text, "category"),
    unit_price: extractOptional(text, "price"),
  };
}