-- Verda — the assistant is free to use, so its use is counted before each job.
create index audit_assistant_idx on audit_log (created_at) where action = 'assistant.start';
