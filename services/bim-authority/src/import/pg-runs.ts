import type postgres from "postgres";
import type { IfcImportReport } from "@permitzip/bim-kernel";
import type { QuerySql } from "../pg-store";
import type { FinalAttempt, ImportRunRow, ImportRunStatus, ImportRunStore } from "./runs";

function toJson(value: unknown): postgres.JSONValue {
  return JSON.parse(JSON.stringify(value)) as postgres.JSONValue;
}

interface Row {
  id: string;
  base_model_id: string;
  branch_model_id: string | null;
  created_by: string;
  reference_id: string;
  source_version_id: string;
  source_sha256: string;
  hours_job_id: string | null;
  status: ImportRunStatus;
  total: number;
  landed: number;
  report: IfcImportReport | null;
  error: string | null;
}

function toRun(r: Row): ImportRunRow {
  return {
    id: r.id,
    baseModelId: r.base_model_id,
    branchModelId: r.branch_model_id,
    createdBy: r.created_by,
    referenceId: r.reference_id,
    sourceVersionId: r.source_version_id,
    sourceSha256: r.source_sha256,
    hostJobId: r.hours_job_id,
    status: r.status,
    total: r.total,
    landed: r.landed,
    report: r.report,
    error: r.error,
  };
}

/** `bim.import_runs` (db/migrations/20261101050500_bim_import_runs.sql). */
export class PgImportRuns implements ImportRunStore {
  constructor(private readonly sql: QuerySql) {}

  async create(row: Omit<ImportRunRow, "branchModelId" | "total" | "landed" | "report" | "error">): Promise<void> {
    await this.sql`
      insert into bim.import_runs (id, base_model_id, created_by, reference_id, source_version_id, source_sha256, hours_job_id, status)
      values (${row.id}, ${row.baseModelId}, ${row.createdBy}, ${row.referenceId}, ${row.sourceVersionId}, ${row.sourceSha256}, ${row.hostJobId}, ${row.status})`;
  }

  async stageFinal(id: string, branchModelId: string, attempt: FinalAttempt): Promise<void> {
    const rows = await this.sql`update bim.import_runs set final_attempt = ${this.sql.json(toJson(attempt))}, updated_at = now()
      where id = ${id} and branch_model_id = ${branchModelId} and status = 'landing' and report is null returning id`;
    if (rows.length !== 1) throw new Error("The import is no longer waiting for its final change");
  }

  /** Match the actual committed change, never a request, a refusal, or merely
   * a head revision. Check the registry again in the same statement. */
  async recoverFinal(row: ImportRunRow): Promise<ImportRunRow | null> {
    if (!row.branchModelId || row.status !== "landing" || row.report) return null;
    await this.sql`
      update bim.import_runs r set
        report = r.final_attempt->'report', total = (r.final_attempt->>'total')::integer,
        landed = (r.final_attempt->>'landed')::integer, final_attempt = null,
        status = 'done', updated_at = now(), finished_at = now()
      from bim.changesets c, bim.models m
      where r.id = ${row.id} and r.status = 'landing' and r.report is null and r.final_attempt is not null
        and r.created_by = ${row.createdBy} and r.base_model_id = ${row.baseModelId}
        and r.branch_model_id = ${row.branchModelId} and m.id = r.branch_model_id
        and m.base_model_id = r.base_model_id and m.branch_created_by = r.created_by
        and c.model_id = m.id and c.actor_id = r.created_by and c.idempotency_key = r.final_attempt->>'key'
        and c.body->'command'->>'type' = 'import_elements'
        and c.body->'command'->>'sourceId' = r.final_attempt->>'sourceId'
        and c.body->'command'->>'chunk' = r.final_attempt->>'chunk'
        and c.body->'command'->>'of' = r.final_attempt->>'chunk'`;
    const current = await this.get(row.id);
    return current?.status === "done" && current.report && current.branchModelId === row.branchModelId
      && current.createdBy === row.createdBy && current.baseModelId === row.baseModelId ? current : null;
  }

  async update(id: string, patch: Partial<Pick<ImportRunRow, "branchModelId" | "status" | "total" | "landed" | "report" | "error">>): Promise<void> {
    const finished = patch.status === "done" || patch.status === "failed" || patch.status === "cancelled";
    const rows = await this.sql`
      update bim.import_runs set
        branch_model_id = coalesce(${patch.branchModelId ?? null}, branch_model_id),
        status = case when status = 'done' then status else coalesce(${patch.status ?? null}, status) end,
        final_attempt = case when ${finished || !!patch.report} then null else final_attempt end,
        total = coalesce(${patch.total ?? null}, total),
        landed = coalesce(${patch.landed ?? null}, landed),
        report = coalesce(${patch.report ? this.sql.json(toJson(patch.report)) : null}, report),
        error = coalesce(${patch.error ? patch.error.slice(0, 500) : null}, error),
        updated_at = now(),
        finished_at = case when ${finished} then now() else finished_at end
      where id = ${id} returning id`;
    if (rows.length !== 1) throw new Error("Import run missing");
  }

  async get(id: string): Promise<ImportRunRow | null> {
    const [row] = await this.sql<Row[]>`
      select id::text, base_model_id, branch_model_id, created_by, reference_id, source_version_id, source_sha256, hours_job_id, status, total, landed, report, error
      from bim.import_runs where id = ${id}`;
    return row ? toRun(row) : null;
  }

  async ownsProposal(branchModelId: string, userId: string): Promise<boolean> {
    const rows = await this.sql`
      select 1 from bim.import_runs where branch_model_id = ${branchModelId} and created_by = ${userId} and status = 'done' limit 1`;
    return rows.length > 0;
  }
}

