# apps/employer-web

The employer-admin dashboard (Brief v2: "aggregate de-identified metrics ONLY, no individual data path").

A minimal, dependency-free web client (`public/`) served same-origin at `/employer`. It calls
**only** `GET /tenant/metrics` and renders aggregate engagement cards (enrolled, actively monitoring,
check-ins completed), or a privacy-suppression message for small tenants (k-anonymity).

The firewall guarantee is **not** in this UI — it's at the data layer: the `app_employer` Postgres
role has **zero privilege** on every PHI table, and the aggregate view is the only thing it can read
(tenant-scoped, small-cell suppressed). This client could only ever display aggregates, because the
API is structurally incapable of returning anything else to an employer principal.

Auth is a **dev shim** (`x-dp-claims` header, employer-admin). Real deployment uses a verified
Supabase JWT. Run the API and open `http://localhost:3000/employer`.
