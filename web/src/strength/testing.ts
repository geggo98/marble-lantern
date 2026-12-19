// Helpers for tests that need the strength of the app as it was before the adaptive mode: manual, classic.
import { memoryStrengthStore } from './settings';

/** A strength store that holds manual + classic: the app then plays the level of the slider with the plain engine, as before the adaptive mode. */
export const manualStrength = (): ReturnType<typeof memoryStrengthStore> => memoryStrengthStore({ mode: 'manual', style: 'classic', guest: false });
