// Keep punctuation: these boundaries must also match the generated voice takes.
export function sentences(script: string) {
  return script.split(/(?<=[。！？!?；;])(?=[^。！？!?；;”」』’])|(?<=\.)\s+|\n+/u)
    .map(s => s.trim()).filter(Boolean);
}
