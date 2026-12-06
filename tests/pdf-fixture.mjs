export function makePDF(count, padding = 0) {
  const commands = "0 0 0 RG 4 w 20 20 m 180 260 l S\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, i) => `${i + 4} 0 R`).join(" ")}] >>`,
    `<< /Length ${commands.length} >>\nstream\n${commands}endstream`,
  ];
  for (let i = 0; i < count; i++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 ${i % 2 ? 300 : 280}] /Contents 3 0 R /Resources << >> >>`);
  }

  if (padding) objects.push(`<< /Length ${padding} >>\nstream\n${"x".repeat(padding)}\nendstream`);
  let source = "%PDF-1.7\n";
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = source.length;
  source += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) source += `${String(offset).padStart(10, "0")} 00000 n \n`;
  source += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(source);
}
