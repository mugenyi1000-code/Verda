-- One index counts today's use of any free AI: the assistant and the project check.
drop index audit_assistant_idx;
create index audit_action_idx on audit_log (action, created_at);
