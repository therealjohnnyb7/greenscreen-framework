export type Outfit = {
  id: string;
  name: string;
  image: string;
};
export type Wardrobe = {
  outfits?: Outfit[];
};
export function parseOutfit(value: any): Outfit {
  const { id, name = "", image } = value ?? {};
  if (
    typeof id !== "string" ||
    !/^[\w-]{1,64}$/.test(id) ||
    typeof name !== "string" ||
    name.length > 80 ||
    typeof image !== "string" ||
    !/^a[a-z0-9]{11}$/.test(image)
  )
    throw Error("Each wardrobe look needs a photo and a name up to 80 characters.");
  return { id, name: name.trim() || "Look", image };
}
export function wornOutfit(person: Wardrobe | null | undefined, value: unknown): Outfit | null {
  if (value == null) return null;
  const outfit = parseOutfit(value);
  const match = person?.outfits?.find((o) => o.id === outfit.id && o.image === outfit.image);
  if (!match) throw Error("Choose a photo from this persona's wardrobe.");
  return parseOutfit(match);
}
export function parseWardrobe(value: any) {
  if (!Array.isArray(value?.outfits) || value.outfits.length > 40) throw Error("Use up to 40 wardrobe photos.");
  const outfits: Outfit[] = value.outfits.map(parseOutfit);
  if (new Set(outfits.map((o) => o.id)).size !== outfits.length) throw Error("Wardrobe look IDs must be unique.");
  return { outfits };
}
export function dressed(prompt: string, outfit?: Outfit | null) {
  if (!outfit) return prompt;
  return [
    prompt,
    "Match the person, clothing and accessories in the supplied portrait exactly in every frame. The portrait overrides conflicting wardrobe instructions. Do not add, remove or change accessories.",
  ]
    .filter(Boolean)
    .join("\n");
}
