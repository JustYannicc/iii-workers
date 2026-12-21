-- Run as the table owner, with the four dedicated role names as psql variables.
BEGIN;
REVOKE ALL ON ledger_tool_weeks FROM PUBLIC, :"gateway", :"writer", :"reader", :"maintenance";
GRANT SELECT, INSERT ON ledger_tool_weeks TO :"writer";
GRANT SELECT ON ledger_tool_weeks TO :"reader";
GRANT SELECT, DELETE ON ledger_tool_weeks TO :"maintenance";
COMMIT;
