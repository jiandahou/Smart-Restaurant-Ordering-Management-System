-- Run after migrations as the database owner. Provision both login roles
-- separately with distinct credentials before applying these grants.
\set ON_ERROR_STOP on

GRANT USAGE ON SCHEMA public TO dineflow_app, dineflow_retention;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO dineflow_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO dineflow_app;

-- The API writes these append-only logs. Only retention can delete rows.
REVOKE UPDATE, DELETE, TRUNCATE ON
    public."AuditLogs", public."OrderEventLogs", public."PaymentEventLogs"
    FROM PUBLIC, dineflow_app;

GRANT SELECT ON
    public."AuditLogs", public."OrderEventLogs", public."PaymentEventLogs", public."LegalHolds"
    TO dineflow_retention;
GRANT DELETE ON
    public."AuditLogs", public."OrderEventLogs", public."PaymentEventLogs"
    TO dineflow_retention;
