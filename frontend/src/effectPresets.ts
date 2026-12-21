import { Effects, NEUTRAL_EFFECTS } from "./api";

// Starting points that ship with the app. They live in the browser, so they cost nothing to store; a preset you saved
// under the same name takes their place.
export const BUILT_IN_PRESETS: { name: string; settings: Effects }[] = [
  { name: "Warm", settings: { ...NEUTRAL_EFFECTS, speed: 0.95, pitch: -1, bass: 4, treble: -2, reverb: 0.1, room_size: 0.3 } },
  { name: "Broadcast", settings: { ...NEUTRAL_EFFECTS, pitch: -2, bass: 5, treble: 3, room_size: 0.2, volume: 2, compress: true } },
  { name: "Telephone", settings: { ...NEUTRAL_EFFECTS, bass: -6, treble: -2, room_size: 0.1, telephone: true } },
  { name: "Cathedral", settings: { ...NEUTRAL_EFFECTS, speed: 0.9, pitch: -1, bass: 1, reverb: 0.8, room_size: 0.95, volume: -2 } },
];
