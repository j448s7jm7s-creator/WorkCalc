export const documentColors = ["default", "gray", "yellow", "green", "orange", "red", "blue"] as const;
type Color = typeof documentColors[number];
export type DocumentStyle = {
  color?: Color; highlight?: Color; bold?: boolean; italic?: boolean; underline?: boolean;
  size?: "small" | "large" | "xlarge";
};

export function validDocumentStyle(value: unknown): value is DocumentStyle {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, val]) => {
    if (key === "color" || key === "highlight") return documentColors.includes(val);
    if (key === "size") return ["small", "large", "xlarge"].includes(val);
    return ["bold", "italic", "underline"].includes(key) && typeof val === "boolean";
  });
}
