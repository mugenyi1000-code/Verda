-- Verda — the safety, health, environment and quality registers.
--
-- Same table as every other record: the kind keeps them apart and the payload
-- keeps their own fields. Only the list of allowed kinds grows.

alter table records drop constraint records_kind_check;
alter table records add constraint records_kind_check check (kind in
  ('incident','action','risk','training','inspection','workforce','subcontractor','equipment',
   'permit','jsa','talk','reading','healthcheck','chemical','waste','ncr','measurement'));
