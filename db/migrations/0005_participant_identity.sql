-- 0005_participant_identity.sql
-- A person is ONE participant. Both the chat front door and the intake flow now converge
-- on a get-or-create keyed by auth_user_id, so this enforces uniqueness (partial: legacy
-- rows with a null auth_user_id are unaffected, and multiple nulls are allowed).
create unique index if not exists participants_auth_user_uniq
  on participants(auth_user_id)
  where auth_user_id is not null;
