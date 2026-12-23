export type Accessory = {
  id: string;
  name: string;
  image: string;
};
export const MAX_ACCESSORIES = 5;
export const MAX_REFS = 10;
export function parseAccessory(value: any): Accessory {
  const { id, name = "", image } = value ?? {};
  if (
    typeof id !== "string" ||
    !/^[\w-]{1,64}$/.test(id) ||
    typeof name !== "string" ||
    name.length > 80 ||
    typeof image !== "string" ||
    !/^a[a-z0-9]{11}$/.test(image)
  )
    throw Error("Each accessory needs a photo and a name up to 80 characters.");
  return { id, name: name.replace(/\s+/g, " ").trim() || "Accessory", image };
}
export function parseAccessories(value: unknown): Accessory[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > MAX_ACCESSORIES) throw Error(`Use up to ${MAX_ACCESSORIES} accessories.`);
  const list = value.map(parseAccessory);
  if (new Set(list.map((a) => a.image)).size !== list.length) throw Error("Select each accessory once.");
  return list;
}
export const personRefs = (photos: number, n: number) => (n ? Math.min(photos, MAX_REFS - n) : photos);
export function equipped(prompt: string, person: number, list?: Accessory[] | null) {
  if (!list?.length) return prompt;
  const items = list.map((a, i) => `@Image ${person + i + 1} (${a.name})`).join(", ");
  return [
    prompt,
    `Accessories: ${items}. The person wears, holds or uses each of these items naturally, clearly visible in every frame and exactly as shown. Take only the item from these images, not any person or background. This overrides any instruction not to add accessories.`,
  ]
    .filter(Boolean)
    .join("\n");
}
