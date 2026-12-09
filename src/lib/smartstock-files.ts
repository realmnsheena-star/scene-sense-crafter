import * as XLSX from "xlsx";

import {
  CATEGORIES,
  formatDateKey,
  type DemoData,
  type Product,
  type ProductCategory,
} from "@/lib/smartstock";

export const FILE_TABLE_COLUMNS = [
  "date",
  "product",
  "qty_sold",
  "current_stock",
  "category",
  "unit_price",
] as const;

export type FileTableField = (typeof FILE_TABLE_COLUMNS)[number];
export type FileTableRow = Record<FileTableField, string> & { id: string };
export type FileTableErrors = Partial<Record<FileTableField, string>>;

export function createFileTableRow(): FileTableRow {
  return {
    id: `row-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    date: formatDateKey(new Date()),
    product: "",
    qty_sold: "",
    current_stock: "",
    category: "",
    unit_price: "",
  };
}

export function isValidDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00`);
  return Number.isFinite(date.getTime()) && formatDateKey(date) === value;
}

export function validateFileTableRow(row: FileTableRow): FileTableErrors {
  const errors: FileTableErrors = {};
  if (!row.date || !isValidDateKey(row.date)) errors.date = "Enter a valid date.";
  if (!row.product.trim()) errors.product = "Enter a product name.";
  const quantity = Number(row.qty_sold);
  if (!row.qty_sold.trim() || !Number.isFinite(quantity) || quantity <= 0) {
    errors.qty_sold = "Quantity sold must be a positive number.";
  }
  const stock = Number(row.current_stock);
  if (!row.current_stock.trim() || !Number.isFinite(stock) || stock < 0) {
    errors.current_stock = "Current stock must be zero or more.";
  }
  if (row.unit_price.trim()) {
    const price = Number(row.unit_price);
    if (!Number.isFinite(price) || price < 0) errors.unit_price = "Enter a valid price or leave it blank.";
  }
  return errors;
}

export function validateFileTable(rows: FileTableRow[]): Map<string, FileTableErrors> {
  const errors = new Map<string, FileTableErrors>();
  rows.forEach((row) => {
    const rowErrors = validateFileTableRow(row);
    if (Object.keys(rowErrors).length > 0) errors.set(row.id, rowErrors);
  });
  return errors;
}

export function fileTableToCsv(rows: FileTableRow[]): string {
  const escape = (value: string) => `"${value.replaceAll('"', '""')}"`;
  return [
    FILE_TABLE_COLUMNS.join(","),
    ...rows.map((row) => FILE_TABLE_COLUMNS.map((column) => escape(row[column])).join(",")),
  ].join("\r\n");
}

export function downloadFileTableCsv(rows: FileTableRow[]): void {
  const blob = new Blob([fileTableToCsv(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "smartstock-sales.csv";
  anchor.click();
  URL.revokeObjectURL(url);
}

export function downloadFileTableExcel(rows: FileTableRow[]): void {
  const sheet = XLSX.utils.aoa_to_sheet([
    [...FILE_TABLE_COLUMNS],
    ...rows.map((row) => FILE_TABLE_COLUMNS.map((column) => row[column])),
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Sales");
  XLSX.writeFile(workbook, "smartstock-sales.xlsx");
}

function normalizedHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function normalizeImportedDate(value: unknown): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return formatDateKey(value);
  if (typeof value === "number") {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) {
      const date = new Date(parsed.y, parsed.m - 1, parsed.d);
      return formatDateKey(date);
    }
  }
  const text = String(value ?? "").trim();
  if (isValidDateKey(text)) return text;
  const parsedDate = new Date(text);
  return Number.isFinite(parsedDate.getTime()) ? formatDateKey(parsedDate) : text;
}

export async function parseSalesFile(file: File): Promise<FileTableRow[]> {
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];
  const sheet = workbook.Sheets[firstSheetName];
  if (!sheet) return [];
  const records = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "", raw: false });
  const importedAt = Date.now();

  return records.map((record, index) => {
    const normalized = new Map(
      Object.entries(record).map(([key, value]) => [normalizedHeader(key), value]),
    );
    const value = (key: FileTableField) => normalized.get(key) ?? "";
    return {
      id: `import-${importedAt}-${index}`,
      date: normalizeImportedDate(value("date")),
      product: String(value("product")).trim(),
      qty_sold: String(value("qty_sold")).trim(),
      current_stock: String(value("current_stock")).trim(),
      category: String(value("category")).trim(),
      unit_price: String(value("unit_price")).trim(),
    };
  });
}

function findCategory(value: string): ProductCategory | undefined {
  return CATEGORIES.find((category) => category.toLowerCase() === value.trim().toLowerCase());
}

export function fileTableToDemoData(rows: FileTableRow[], existing: DemoData): DemoData {
  const productsById = new Map<string, Product>();
  const idsByName = new Map<string, string>();
  const sales = rows.map((row, index) => {
    const key = row.product.trim().toLowerCase();
    const existingProduct = existing.products.find((product) => product.name.trim().toLowerCase() === key);
    const knownId = idsByName.get(key);
    const id = knownId ?? existingProduct?.id ?? `file-product-${idsByName.size + 1}`;
    idsByName.set(key, id);
    const previous = productsById.get(id);
    const category = findCategory(row.category) ?? previous?.category ?? existingProduct?.category ?? "Accessories";
    const price = row.unit_price.trim()
      ? Number(row.unit_price)
      : previous?.unitPrice ?? existingProduct?.unitPrice ?? 0;
    productsById.set(id, {
      id,
      name: existingProduct?.name ?? previous?.name ?? row.product.trim(),
      category,
      unitPrice: price,
      stock: Number(row.current_stock),
    });
    return {
      id: `file-sale-${index + 1}`,
      productId: id,
      quantity: Number(row.qty_sold),
      date: row.date,
    };
  });

  return { products: [...productsById.values()], sales };
}