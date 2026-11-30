import { useCallback, useState } from "react";
import {
  assistantCharacters,
  defaultAssistantCharacter,
  type AssistantCharacterId,
} from "../config/assistantCharacters";

const STORAGE_KEY = "omni-assistant-character";

function getInitialCharacterId(): AssistantCharacterId {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    const match = assistantCharacters.find((item) => item.id === stored);
    return match ? match.id : defaultAssistantCharacter.id;
  } catch {
    return defaultAssistantCharacter.id;
  }
}

export function useAssistantCharacter() {
  const [characterId, setCharacterId] = useState<AssistantCharacterId>(
    getInitialCharacterId,
  );

  const character =
    assistantCharacters.find((item) => item.id === characterId) ??
    defaultAssistantCharacter;

  const selectCharacter = useCallback((nextId: AssistantCharacterId) => {
    setCharacterId(nextId);
    try {
      localStorage.setItem(STORAGE_KEY, nextId);
    } catch {
      // Ignore storage failures
    }
  }, []);

  return { character, characterId, selectCharacter };
}
