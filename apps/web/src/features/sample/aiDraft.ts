/**
 * Whether the AI drafter (judge path B) is wired into this build. Step 6 of the checklist shows
 * "coming in this release" until it is. The backend reports the step as not done until the drafter
 * records a draft; when Part B lands, read its capability here instead of returning `false`.
 */
export function useAiDraftAvailable(): boolean {
  return false;
}
