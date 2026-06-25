import type { Profile, ProfileStore } from "@dp/contracts";
import type { DbClient } from "./client.js";

/** Demographic profile persistence on the participant row (firewalled health data). */
export class PgProfileRepo implements ProfileStore {
  constructor(private readonly db: DbClient) {}

  async getProfile(participantId: string): Promise<Profile> {
    const res = await this.db.query<{
      date_of_birth: string | null;
      sex: string | null;
      education_years: number | null;
    }>(
      // to_char forces a stable 'YYYY-MM-DD' string (avoids Date/string ambiguity across drivers).
      `select to_char(date_of_birth, 'YYYY-MM-DD') as date_of_birth, sex, education_years
         from participants where id = $1`,
      [participantId],
    );
    const row = res.rows[0];
    return {
      dateOfBirth: row?.date_of_birth ?? null,
      sex: row?.sex ?? null,
      educationYears: row?.education_years ?? null,
    };
  }

  async setProfile(participantId: string, profile: Profile): Promise<void> {
    await this.db.query(
      `update participants set date_of_birth = $2, sex = $3, education_years = $4 where id = $1`,
      [participantId, profile.dateOfBirth, profile.sex, profile.educationYears],
    );
  }
}
