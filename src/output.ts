export function csv(rows: Record<string, unknown>[]) {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  function quote(value: unknown) {
    const s = String(value ?? "");
    const prefix =
      typeof value === "string" &&
      /^(?:\s*[=+@\-＝＋－＠]|\s*[\t\r\n])/u.test(s)
        ? "'"
        : "";
    return '"' + prefix + s.replaceAll('"', '""') + '"';
  }
  return [keys, ...rows.map((row) => keys.map((k) => row[k]))]
    .map((row) => row.map(quote).join(","))
    .join("\n");
}
