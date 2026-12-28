export interface MediaDanceState {
  enabled: boolean;
  dancing: boolean;
  playing: boolean;
  title: string;
  artist: string;
  sourceApp: string;
  peak: number;
  tempoScale: number;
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
};
