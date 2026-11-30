export type AssistantCharacterId =
  | "omni"
  | "neko"
  | "astro"
  | "owl"
  | "sprite";

export interface AssistantCharacterMeta {
  id: AssistantCharacterId;
  name: string;
  tagline: string;
}

export const assistantCharacters: AssistantCharacterMeta[] = [
  {
    id: "omni",
    name: "Omni",
    tagline: "Mecha klasik futuristik",
  },
  {
    id: "neko",
    name: "Neko",
    tagline: "Kucing cyber lincah",
  },
  {
    id: "astro",
    name: "Astro",
    tagline: "Robot penjelajah angkasa",
  },
  {
    id: "owl",
    name: "Owl",
    tagline: "Burung hantu AI cerdas",
  },
  {
    id: "sprite",
    name: "Sprite",
    tagline: "Roh hologram magis",
  },
];

export const defaultAssistantCharacter = assistantCharacters[0];
