// Tones that ship with the app. The model follows a full description of how to speak much better than a word or two
// ("Deep crying" barely changed the voice), so picking one fills the field with the whole instruction, ready to edit.
export const TONE_PRESETS: { name: string; instruct: string }[] = [
  { name: "Crying", instruct: "Speak while sobbing uncontrollably, voice trembling and breaking, with shaky breaths between words" },
  { name: "Sad", instruct: "Speak in a low, sorrowful voice, slow and heavy, close to tears" },
  { name: "Angry", instruct: "Speak furiously, almost shouting, with a hard, tense voice and sharp emphasis on every word" },
  { name: "Excited", instruct: "Speak with bursting excitement, fast and energetic, with a bright, rising voice" },
  { name: "Scared", instruct: "Speak in a frightened, trembling voice, breathless and hurried, as if in danger" },
  { name: "Whisper", instruct: "Speak in a very soft, breathy whisper, close to the listener, as if sharing a secret" },
  { name: "Calm", instruct: "Speak in a calm, warm and gentle voice, slow and relaxed, with natural pauses" },
  { name: "Sarcastic", instruct: "Speak in a dry, sarcastic voice, drawing out words with exaggerated, mocking emphasis" },
];
