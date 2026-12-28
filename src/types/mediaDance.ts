export type GrooveStyle = "mellow" | "chill" | "pop" | "dangdut" | "hype";

export interface MediaDanceState {
  enabled: boolean;
  dancing: boolean;
  playing: boolean;
  title: string;
  artist: string;
  sourceApp: string;
  peak: number;
  tempoScale: number;
  bpm: number;
  grooveStyle: GrooveStyle;
  grooveLabel: string;
  intensity: number;
}

export const defaultMediaDanceState: MediaDanceState = {
  enabled: true,
  dancing: false,
  playing: false,
  title: "",
  artist: "",
  sourceApp: "",
  peak: 0,
  tempoScale: 1,
  bpm: 100,
  grooveStyle: "pop",
  grooveLabel: "Groove Pop",
  intensity: 0.65,
};
