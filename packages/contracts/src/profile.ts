/**
 * A person's stable demographic profile (UX: captured once, reused every session so the chat
 * doesn't re-ask date of birth / sex / education). Health data, owned by the participant.
 * The age BAND is derived from `dateOfBirth` deterministically by the engine, never stored as
 * the source of truth.
 */
export interface Profile {
  dateOfBirth: string | null; // YYYY-MM-DD
  sex: string | null; // M | F | other
  educationYears: number | null;
}

export interface ProfileStore {
  getProfile(participantId: string): Promise<Profile>;
  setProfile(participantId: string, profile: Profile): Promise<void>;
}
