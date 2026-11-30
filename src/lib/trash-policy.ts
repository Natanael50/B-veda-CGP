export function canPermanentlyDeleteFolder(isInTrash: boolean, hasActiveContents: boolean): boolean {
  return isInTrash && !hasActiveContents;
}
