export type CodexModel = { id: string; name: string; reasoningEfforts: string[]; defaultReasoningEffort?: string; isDefault: boolean };

// Efforts are advertised strings, not a fixed enum: newer Codex models can
// introduce options without requiring another bridge release.
export const codexEffortPattern = /^[a-z][a-z0-9_-]{0,31}$/;

// Codex omits ".0" in IDs such as gpt-6-astra and labels some models Legacy only in the description.
function hiddenFromPicker(model: {model: string; displayName?: unknown; description?: unknown}) {
  return /^gpt-6(?:\.0|\.2-astra)?(?:-|$)/i.test(model.model)
    || /\blegacy\b/i.test(model.model)
    || (typeof model.displayName === 'string' && /\blegacy\b/i.test(model.displayName))
    || (typeof model.description === 'string' && /^\s*legacy\b/i.test(model.description));
}

// Previously saved runs still need effort validation against the full provider catalog.
export function codexModels(data: unknown, purpose: 'picker' | 'validation' = 'picker'): CodexModel[] {
  if (!Array.isArray(data)) return [];
  return data.filter(model => model && !model.hidden && typeof model.model === 'string'
    && (purpose === 'validation' || !hiddenFromPicker(model))).map(model => {
    const reasoningEfforts: string[] = [...new Set<string>((Array.isArray(model.supportedReasoningEfforts) ? model.supportedReasoningEfforts : [])
      .map((option: any) => option?.reasoningEffort).filter((effort: unknown): effort is string => typeof effort === 'string' && codexEffortPattern.test(effort)))];
    return { id: model.model, name: typeof model.displayName === 'string' ? model.displayName : model.model, reasoningEfforts,
      ...(reasoningEfforts.includes(model.defaultReasoningEffort) ? { defaultReasoningEffort: model.defaultReasoningEffort as string } : {}), isDefault: model.isDefault === true };
  });
}
