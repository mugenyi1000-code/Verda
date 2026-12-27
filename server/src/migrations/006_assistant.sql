-- Verda — the assistant's jobs, and audits, become shared records.
--
-- A job is the story of one piece of work: papers read, audit, report, who
-- signed it. Audits lived on one device only; the office could not see them.

alter table records drop constraint records_kind_check;
alter table records add constraint records_kind_check check (kind in
  ('incident','action','risk','training','inspection','workforce','subcontractor','equipment',
   'permit','jsa','talk','reading','healthcheck','chemical','waste','ncr','measurement',
   'journey','audit'));
