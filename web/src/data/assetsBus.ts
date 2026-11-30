import { useSyncExternalStore } from 'react';

// Brand assets are read by the assets panel and by every script editor: a change in one refreshes the others.
let version = 0;
const listeners = new Set<() => void>();
export const bumpAssets = (): void => { version += 1; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useAssetsVersion = (): number => useSyncExternalStore(subscribe, () => version, () => version);
